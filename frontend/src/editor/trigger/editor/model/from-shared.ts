// shared v4 → EditorDoc：把 TriggerDefV4 / MacroDef 导入编辑器模型。
import type {
  ComponentFamily,
  ComponentNode,
  ComponentNodeObject,
  MacroBodyNode,
  MacroDef,
  MacroInstance,
  MacroParamValue,
  MacroSlotValue,
  ParamValue,
  TriggerDefV4,
} from '@dl/shared';
import { getComponent, isMacroInstance } from '@dl/shared';
import { isComponentMacroDef } from '@dl/shared';
import { isMacroBodyMacroNode } from '@dl/shared';
import {
  emptySelection,
  type EditorDoc,
  type EditorNode,
  type EditorParam,
  type EditorSlotValue,
  type MacroMeta,
  type UidAllocator,
} from './types';
import { isMacroNode } from './nodes';

export class EditorBuildError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'EditorBuildError';
  }
}

export interface ImportContext {
  ids: UidAllocator;
  values: EditorNode[];
  macros: MacroDef[];
}

function resolveFamily(op: string, hint: ComponentFamily): ComponentFamily {
  if (getComponent(hint, op)) return hint;
  if (getComponent('value', op)) return 'value';
  if (getComponent('condition', op)) return 'condition';
  if (getComponent('effect', op)) return 'effect';
  return hint;
}

function registerValue(node: EditorNode, ctx: ImportContext): void {
  if (isMacroNode(node)) return;
  if (!ctx.values.some((entry) => entry.uid === node.uid)) ctx.values.push(node);
}

function convertParam(value: ParamValue, ctx: ImportContext): EditorParam {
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
      for (const [key, inner] of Object.entries(value.fields)) fields[key] = convertParam(inner, ctx);
      return { kind: value.kind, fields };
    }
    case 'value': {
      const node = convertNode(value.node, 'value', ctx);
      registerValue(node, ctx);
      return { kind: 'value', node };
    }
  }
}

function convertSlots(
  slots: ComponentNodeObject['slots'],
  family: ComponentFamily,
  op: string,
  ctx: ImportContext,
): Record<string, EditorSlotValue | undefined> {
  const def = getComponent(family, op);
  const out: Record<string, EditorSlotValue | undefined> = {};
  for (const [key, value] of Object.entries(slots ?? {})) {
    if (value === undefined) continue;
    const slotDef = def?.slots?.find((slot) => slot.name === key);
    const slotKind = slotDef?.slotKind ?? 'condition';
    out[key] = Array.isArray(value)
      ? value.map((child) => convertNode(child, slotKind, ctx))
      : convertNode(value, slotKind, ctx);
  }
  return out;
}

export function convertNode(node: ComponentNode, hint: ComponentFamily, ctx: ImportContext): EditorNode {
  if (isMacroInstance(node)) {
    return {
      kind: 'macro',
      uid: ctx.ids.nextUid(),
      macroId: node.macroId,
      version: node.version,
      params: convertMacroInstanceParams(node, ctx),
      slots: convertInstanceSlots(node, ctx),
    };
  }
  const family = resolveFamily(node.op, hint);
  const params: Record<string, EditorParam> = {};
  for (const [key, value] of Object.entries(node.params)) params[key] = convertParam(value, ctx);
  const result: EditorNode = {
    kind: 'component',
    uid: ctx.ids.nextUid(),
    family,
    op: node.op,
    params,
    slots: convertSlots(node.slots, family, node.op, ctx),
  };
  if (node.cid) result.cid = node.cid;
  return result;
}

function convertMacroInstanceParams(node: MacroInstance, ctx: ImportContext): Record<string, EditorParam> {
  const params: Record<string, EditorParam> = {};
  for (const [key, value] of Object.entries(node.params)) params[key] = convertParam(value, ctx);
  return params;
}

function convertInstanceSlots(
  node: MacroInstance,
  ctx: ImportContext,
): Record<string, EditorSlotValue | undefined> {
  const out: Record<string, EditorSlotValue | undefined> = {};
  for (const [key, value] of Object.entries(node.slots ?? {})) {
    if (value === undefined) continue;
    out[key] = Array.isArray(value)
      ? value.map((child) => convertNode(child, 'condition', ctx))
      : convertNode(value, 'condition', ctx);
  }
  return out;
}

/** TriggerDefV4 → EditorDoc（地图/地形共用）。 */
export function fromTriggerDef(def: TriggerDefV4, ids: UidAllocator, macros: MacroDef[] = []): EditorDoc {
  const ctx: ImportContext = { ids, values: [], macros };
  const condition = convertNode(def.when, 'condition', ctx);
  const effects = def.effects.map((effect) => convertNode(effect, 'effect', ctx));
  for (const entry of def.components ?? []) {
    const family = isMacroInstance(entry.node)
      ? 'value'
      : getComponent('value', entry.node.op)
        ? 'value'
        : 'condition';
    const node = convertNode(entry.node, family, ctx);
    if (!isMacroNode(node)) node.cid = entry.cid;
    registerValue(node, ctx);
  }
  return {
    condition,
    effects,
    free: [],
    values: ctx.values,
    macros,
    selection: emptySelection(),
  };
}

// ---------- 宏 ----------

function convertMacroParam(value: MacroParamValue, ctx: ImportContext): EditorParam {
  switch (value.kind) {
    case 'literal':
      return value.type
        ? { kind: 'literal', type: value.type, value: value.value }
        : { kind: 'literal', value: value.value };
    case 'modifier':
      return { kind: 'modifier', modifier: value.modifier };
    case 'hole':
      return { kind: 'hole', name: value.name };
    case 'slotRef':
      return { kind: 'slotRef', name: value.name };
    case 'value': {
      const node = convertMacroNode(value.node, 'value', ctx);
      registerValue(node, ctx);
      return { kind: 'value', node };
    }
    case 'patch':
    case 'args': {
      const fields: Record<string, EditorParam> = {};
      for (const [key, inner] of Object.entries(value.fields)) {
        fields[key] = convertMacroParam(inner, ctx);
      }
      return { kind: value.kind, fields };
    }
  }
}

function convertMacroSlots(
  slots: MacroBodyNode['slots'],
  family: ComponentFamily,
  op: string,
  ctx: ImportContext,
): Record<string, EditorSlotValue | undefined> {
  const def = getComponent(family, op);
  const out: Record<string, EditorSlotValue | undefined> = {};
  for (const [key, value] of Object.entries(slots ?? {})) {
    if (value === undefined) continue;
    const slotDef = def?.slots?.find((slot) => slot.name === key);
    const slotKind = slotDef?.slotKind ?? 'condition';
    out[key] = convertMacroSlotValue(value, slotKind, ctx);
  }
  return out;
}

function isMacroSlotRefValue(value: MacroSlotValue): value is { kind: 'slotRef'; name: string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    'kind' in value &&
    (value as { kind?: unknown }).kind === 'slotRef'
  );
}

function convertMacroSlotValue(
  value: MacroSlotValue,
  slotKind: ComponentFamily,
  ctx: ImportContext,
): EditorSlotValue {
  if (isMacroSlotRefValue(value)) return { kind: 'slotRef', name: value.name };
  if (Array.isArray(value)) return value.map((child) => convertMacroNode(child, slotKind, ctx));
  return convertMacroNode(value, slotKind, ctx);
}

export function convertMacroNode(
  node: MacroBodyNode,
  hint: ComponentFamily,
  ctx: ImportContext,
): EditorNode {
  if (isMacroBodyMacroNode(node)) {
    const params: Record<string, EditorParam> = {};
    for (const [key, value] of Object.entries(node.params)) params[key] = convertMacroParam(value, ctx);
    const slots: Record<string, EditorSlotValue | undefined> = {};
    for (const [key, value] of Object.entries(node.slots ?? {})) {
      if (value === undefined) continue;
      slots[key] = convertMacroSlotValue(value, 'condition', ctx);
    }
    return {
      kind: 'macro',
      uid: ctx.ids.nextUid(),
      macroId: node.macroId,
      version: node.version,
      params,
      slots,
    };
  }
  const family = resolveFamily(node.op, hint);
  const params: Record<string, EditorParam> = {};
  for (const [key, value] of Object.entries(node.params)) params[key] = convertMacroParam(value, ctx);
  const result: EditorNode = {
    kind: 'component',
    uid: ctx.ids.nextUid(),
    family,
    op: node.op,
    params,
    slots: convertMacroSlots(node.slots, family, node.op, ctx),
  };
  if (node.cid) result.cid = node.cid;
  return result;
}

export function macroMetaOf(macro: MacroDef): MacroMeta {
  const component = isComponentMacroDef(macro) ? macro : null;
  return {
    id: macro.id,
    version: macro.version,
    schemaVersion: macro.schemaVersion,
    kind: macro.kind,
    // 触发器宏没有组件 family；占位 effect，只有组件宏 profile 会读取。
    family: component ? component.family : 'effect',
    slots: macro.slots.map((slot) => ({ ...slot })),
    display: component
      ? { label: component.display.label, template: [...component.display.template] }
      : { label: macro.display.label, template: [] },
    ...(macro.holeDefaults ? { holeDefaults: { ...macro.holeDefaults } } : {}),
  };
}

/** MacroDef → EditorDoc + meta（仅组件宏；触发器宏走 fromTriggerMacroDef）。 */
export function fromMacroDef(
  macro: MacroDef,
  ids: UidAllocator,
): { doc: EditorDoc; meta: MacroMeta } {
  if (!isComponentMacroDef(macro)) {
    throw new EditorBuildError('editor.macro_kind', '触发器组合宏请使用组合宏编辑器');
  }
  const ctx: ImportContext = { ids, values: [], macros: [] };
  const bodies = Array.isArray(macro.body) ? macro.body : [macro.body];
  const doc: EditorDoc = {
    condition: null,
    effects: [],
    free: [],
    values: [],
    macros: [],
    selection: emptySelection(),
  };
  if (macro.kind === 'component') {
    const root = bodies[0] ? convertMacroNode(bodies[0], macro.family, ctx) : null;
    if (root) {
      if (macro.family === 'condition') doc.condition = root;
      else if (macro.family === 'effect') doc.effects = [root];
      else {
        registerValue(root, ctx);
        doc.selection = { valueUid: root.uid, valueTrail: [root.uid] };
      }
    }
  } else {
    doc.effects = bodies.map((body) => convertMacroNode(body, macro.family, ctx));
  }
  doc.values = ctx.values;
  return { doc, meta: macroMetaOf(macro) };
}
