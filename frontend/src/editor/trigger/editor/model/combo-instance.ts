// 触发器组合实例的编辑器模型：虚拟宿主节点（hole 参数 + slot 子树）+ 双向转换 + 校验映射。
//
// 实例编辑区只展示组合宏声明的 when / then 文本：
// - hole → 参数槽（ParamSlot）
// - slot → 拖放位（SlotEditor）
// 内部触发器结构不可见、不可增删。
import type {
  ComponentDisplay,
  ComponentNode,
  ComponentNodeObject,
  ComponentMacroDef,
  MacroDef,
  MapView,
  ParamDef,
  ParamValue,
  SlotDef,
  TriggerMacroDef,
  TriggerMacroInstance,
} from '@dl/shared';
import {
  deriveMacroHoles,
  expandTriggerEntries,
  getComponent,
  isMacroInstance,
  makeContext,
  validateTriggerList,
} from '@dl/shared';
import { convertNode } from './to-shared';
import { isMacroNode, isSlotRef, walkDoc } from './nodes';
import type { EditorDoc, EditorIssue, EditorNode, EditorParam, EditorSlotValue, UidAllocator } from './types';

/** 虚拟宿主节点 uid；只在实例编辑会话里存在，不序列化。 */
export const COMBO_INSTANCE_UID = 'combo_instance';
export const COMBO_INSTANCE_OP = '__combo_instance__';

export function isComboMacro(macro: MacroDef | null | undefined): macro is TriggerMacroDef {
  return !!macro && macro.kind === 'trigger';
}

/** 组合实例的展示模板：拆成条件区 / 效果区两个 ComponentDisplay。 */
export function comboDisplay(macro: TriggerMacroDef): {
  when: ComponentDisplay;
  then: ComponentDisplay;
} {
  return {
    when: { label: `${macro.display.label}（条件）`, template: macro.display.when },
    then: { label: `${macro.display.label}（效果）`, template: macro.display.then },
  };
}

/** 组合宏的 hole → 参数定义（与 ComponentCard 里的宏实例参数同一套推导）。 */
export function comboHoleParams(macro: TriggerMacroDef): ParamDef[] {
  const holes = deriveMacroHoles(macro, macro.dependencies ?? []).holes;
  return holes.map((hole): ParamDef => {
    const fallback = macro.holeDefaults?.[hole.name] ?? hole.types[0];
    return {
      key: hole.name,
      label: hole.name,
      type: {
        kind: 'static',
        accepted: hole.types,
        ...(hole.types.length > 1 && fallback ? { defaultType: fallback } : {}),
      },
    };
  });
}

export function comboSlotDefs(macro: TriggerMacroDef): SlotDef[] {
  return macro.slots.map((slot) => ({ ...slot }));
}

function valueToParam(value: ParamValue, ids: UidAllocator): EditorParam {
  switch (value.kind) {
    case 'literal':
      return value.type
        ? { kind: 'literal', type: value.type, value: value.value }
        : { kind: 'literal', value: value.value };
    case 'modifier':
      return { kind: 'modifier', modifier: value.modifier };
    case 'patch':
    case 'args': {
      const fields: Record<string, EditorParam> = {};
      for (const [key, inner] of Object.entries(value.fields)) fields[key] = valueToParam(inner, ids);
      return { kind: value.kind, fields };
    }
    case 'value':
      return { kind: 'value', node: convertIncomingNode(value.node, ids) };
  }
}

function convertIncomingNode(node: ComponentNode, ids: UidAllocator): EditorNode {
  if (isMacroInstance(node)) {
    const params: Record<string, EditorParam> = {};
    for (const [key, value] of Object.entries(node.params)) params[key] = valueToParam(value, ids);
    const slots: Record<string, EditorSlotValue | undefined> = {};
    for (const [key, value] of Object.entries(node.slots ?? {})) {
      if (value === undefined) continue;
      slots[key] = Array.isArray(value)
        ? value.map((child) => convertIncomingNode(child, ids))
        : convertIncomingNode(value, ids);
    }
    return {
      kind: 'macro',
      uid: ids.nextUid(),
      macroId: node.macroId,
      version: node.version,
      params,
      slots,
    };
  }
  const params: Record<string, EditorParam> = {};
  for (const [key, value] of Object.entries(node.params)) params[key] = valueToParam(value, ids);
  const slots: Record<string, EditorSlotValue | undefined> = {};
  for (const [key, value] of Object.entries(node.slots ?? {})) {
    if (value === undefined) continue;
    slots[key] = Array.isArray(value)
      ? value.map((child) => convertIncomingNode(child, ids))
      : convertIncomingNode(value, ids);
  }
  const family = getComponent('value', node.op)
    ? 'value'
    : getComponent('condition', node.op)
      ? 'condition'
      : 'effect';
  return {
    kind: 'component',
    uid: ids.nextUid(),
    family,
    op: node.op,
    params,
    slots,
    ...(node.cid ? { cid: node.cid } : {}),
  };
}

/** 实例 → EditorDoc：虚拟宿主节点放在 free 区（永不提交）。 */
export function fromComboInstance(
  instance: TriggerMacroInstance,
  _macro: TriggerMacroDef,
  ids: UidAllocator,
  macros: MacroDef[],
): EditorDoc {
  const params: Record<string, EditorParam> = {};
  for (const [key, value] of Object.entries(instance.params)) params[key] = valueToParam(value, ids);
  const slots: Record<string, EditorSlotValue | undefined> = {};
  for (const [key, value] of Object.entries(instance.slots ?? {})) {
    if (value === undefined) continue;
    slots[key] = Array.isArray(value)
      ? value.map((child) => convertIncomingNode(child, ids))
      : convertIncomingNode(value, ids);
  }
  const node: EditorNode = {
    kind: 'component',
    uid: COMBO_INSTANCE_UID,
    // family 只影响通用卡片渲染；实例编辑区不走 ComponentCard。
    family: 'effect',
    op: COMBO_INSTANCE_OP,
    params,
    slots,
  };
  return {
    condition: null,
    effects: [],
    free: [node],
    values: [],
    macros,
    selection: { valueUid: null, valueTrail: [] },
  };
}

export function comboInstanceNode(doc: EditorDoc): EditorNode | undefined {
  return doc.free.find((node) => node.uid === COMBO_INSTANCE_UID);
}

function paramToValue(doc: EditorDoc, param: EditorParam): ParamValue {
  switch (param.kind) {
    case 'literal':
      return param.type
        ? { kind: 'literal', type: param.type, value: param.value }
        : { kind: 'literal', value: param.value };
    case 'modifier':
      return { kind: 'modifier', modifier: param.modifier };
    case 'patch':
    case 'args': {
      const fields: Record<string, ParamValue> = {};
      for (const [key, inner] of Object.entries(param.fields)) fields[key] = paramToValue(doc, inner);
      return { kind: param.kind, fields };
    }
    case 'value':
      return { kind: 'value', node: convertEditorNode(doc, param.node) };
    case 'hole':
    case 'slotRef':
      throw new Error('组合实例参数不支持 hole / slotRef');
  }
}

function convertEditorNode(doc: EditorDoc, node: EditorNode): ComponentNode {
  if (isMacroNode(node)) {
    const params: Record<string, ParamValue> = {};
    for (const [key, value] of Object.entries(node.params)) params[key] = paramToValue(doc, value);
    const slots: Record<string, ComponentNode | ComponentNode[]> = {};
    for (const [key, value] of Object.entries(node.slots ?? {})) {
      if (!value || isSlotRef(value)) continue;
      if (Array.isArray(value)) slots[key] = value.map((child) => convertEditorNode(doc, child));
      else slots[key] = convertEditorNode(doc, value);
    }
    return {
      kind: 'macro',
      macroId: node.macroId,
      version: node.version,
      params,
      ...(Object.keys(slots).length > 0 ? { slots } : {}),
    };
  }
  return convertNode(doc, node, {
    componentCids: new Set(),
    allowHole: false,
    allowSlotRef: false,
    stack: new Set(),
  });
}

/** EditorDoc → TriggerMacroInstance；缺参数时抛错。 */
export function buildComboInstance(doc: EditorDoc, id: string, macro: TriggerMacroDef): TriggerMacroInstance {
  const node = comboInstanceNode(doc);
  if (!node) throw new Error('组合实例编辑状态丢失');
  const params: Record<string, ParamValue> = {};
  for (const [key, value] of Object.entries(node.params)) params[key] = paramToValue(doc, value);
  const slots: Record<string, ComponentNode | ComponentNode[]> = {};
  for (const slot of macro.slots) {
    const value = node.slots[slot.name];
    if (!value || isSlotRef(value)) continue;
    if (Array.isArray(value)) {
      if (value.length > 0) slots[slot.name] = value.map((child) => convertEditorNode(doc, child));
    } else {
      slots[slot.name] = convertEditorNode(doc, value);
    }
  }
  return {
    kind: 'triggerMacro',
    id,
    macroId: macro.id,
    version: macro.version,
    params,
    ...(Object.keys(slots).length > 0 ? { slots } : {}),
  };
}

export interface ComboValidationContext {
  mapView?: MapView | null;
  triggerIds: string[];
  textIds: string[];
  varIds: string[];
  macros: MacroDef[];
  /** 已存在的普通触发器条目（用于 id 域） */
  entries: readonly { id: string }[];
}

/** 实例编辑区校验：先序列化，再走共享实例校验，把 path 映射回虚拟节点。 */
export function validateComboInstanceDoc(
  doc: EditorDoc,
  id: string,
  macro: TriggerMacroDef,
  ctx: ComboValidationContext,
): EditorIssue[] {
  let instance: TriggerMacroInstance;
  try {
    instance = buildComboInstance(doc, id, macro);
  } catch (error) {
    return [
      {
        code: 'editor.combo_build',
        severity: 'error',
        message: error instanceof Error ? error.message : String(error),
        global: true,
      },
    ];
  }
  const expanded = expandTriggerEntries(ctx.entries as never, ctx.macros);
  const triggerIds = new Set<string>([...ctx.triggerIds, ...expanded.triggers.map((trigger) => trigger.id)]);
  const validation = validateTriggerList([instance], makeContext({
    context: 'map',
    map: ctx.mapView ?? undefined,
    triggerIds,
    textIds: ctx.textIds,
    varIds: ctx.varIds,
    macros: ctx.macros,
  }));
  const node = comboInstanceNode(doc);
  return validation.map((issue): EditorIssue => {
    const base: EditorIssue = {
      code: issue.code,
      severity: issue.severity === 'error' ? 'error' : 'warning',
      message: issue.message,
    };
    if (!node) return { ...base, global: true };
    const prefix = `${id}.params.`;
    if (issue.path?.startsWith(prefix)) {
      return { ...base, nodeUid: node.uid, paramPath: issue.path.slice(prefix.length) };
    }
    const slotPrefix = `${id}.slots.`;
    if (issue.path?.startsWith(slotPrefix)) {
      return { ...base, nodeUid: node.uid };
    }
    return { ...base, global: true };
  });
}

export function walkComboDocNodes(doc: EditorDoc): EditorNode[] {
  const nodes: EditorNode[] = [];
  walkDoc(doc, (node) => nodes.push(node));
  return nodes;
}

export type { ComponentNodeObject, ComponentMacroDef };
