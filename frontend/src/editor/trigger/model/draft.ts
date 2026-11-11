// 编辑器草稿模型：ComponentNode + 稳定 uid；提交时剥离 uid 产出 v4 JSON。
import type {
  ComponentDef,
  ComponentNode,
  ComponentNodeObject,
  LiteralValue,
  MacroInstance,
  ParamModifier,
  ParamValue,
  TriggerDefV4,
  TriggerDelayV4,
  TypeId,
  ValueLibraryEntry,
} from '@dl/shared';
import { defaultComponentNode, getComponent, isMacroInstance } from '@dl/shared';
import type { DefaultContext } from '@dl/shared';

export interface DraftIds {
  nextUid(): number;
  nextCid(): string;
}

export type DraftParam =
  | { kind: 'literal'; type?: TypeId; value: LiteralValue }
  | { kind: 'value'; node: DraftComponent }
  | { kind: 'modifier'; modifier: ParamModifier }
  | { kind: 'patch'; fields: Record<string, DraftParam> }
  | { kind: 'args'; fields: Record<string, DraftParam> };

export interface DraftNode {
  uid: number;
  op: string;
  cid?: string;
  listFromArg?: string;
  params: Record<string, DraftParam>;
  slots?: Record<string, DraftComponent | DraftComponent[] | undefined>;
}

export interface DraftMacroNode {
  uid: number;
  kind: 'macro';
  macroId: string;
  version: number;
  params: Record<string, DraftParam>;
  slots?: Record<string, DraftComponent | DraftComponent[] | undefined>;
}

export type DraftComponent = DraftNode | DraftMacroNode;

export function isDraftMacro(node: DraftComponent): node is DraftMacroNode {
  return 'kind' in node && node.kind === 'macro';
}

export interface DraftTrigger {
  id: string;
  priority: number;
  once: boolean;
  repeatable: boolean;
  when: DraftComponent;
  effects: DraftComponent[];
  delay?: TriggerDelayV4;
  components: DraftComponent[];
  terrain?: { slot: number; tile: number; rule_id: string };
}

// ---------- 参数转换 ----------

function fromParam(value: ParamValue, ids: DraftIds): DraftParam {
  switch (value.kind) {
    case 'literal':
      return value.type
        ? { kind: 'literal', type: value.type, value: value.value }
        : { kind: 'literal', value: value.value };
    case 'modifier':
      return { kind: 'modifier', modifier: value.modifier };
    case 'value':
      return { kind: 'value', node: fromComponent(value.node, ids) };
    case 'patch':
    case 'args': {
      const fields: Record<string, DraftParam> = {};
      for (const [key, inner] of Object.entries(value.fields)) {
        fields[key] = fromParam(inner, ids);
      }
      return { kind: value.kind, fields };
    }
  }
}

function toParam(value: DraftParam): ParamValue {
  switch (value.kind) {
    case 'literal':
      return value.type
        ? { kind: 'literal', type: value.type, value: value.value }
        : { kind: 'literal', value: value.value };
    case 'modifier':
      return { kind: 'modifier', modifier: value.modifier };
    case 'value':
      return { kind: 'value', node: toComponent(value.node) };
    case 'patch':
    case 'args': {
      const fields: Record<string, ParamValue> = {};
      for (const [key, inner] of Object.entries(value.fields)) {
        fields[key] = toParam(inner);
      }
      return { kind: value.kind, fields };
    }
  }
}

function fromSlots(
  slots: ComponentNodeObject['slots'],
  ids: DraftIds,
): Record<string, DraftComponent | DraftComponent[]> | undefined {
  if (!slots) return undefined;
  const out: Record<string, DraftComponent | DraftComponent[]> = {};
  for (const [key, value] of Object.entries(slots)) {
    if (value === undefined) continue;
    out[key] = Array.isArray(value)
      ? value.map((child) => fromComponent(child, ids))
      : fromComponent(value, ids);
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function fromComponent(node: ComponentNode, ids: DraftIds): DraftComponent {
  if (isMacroInstance(node)) return fromMacro(node, ids);
  const params: Record<string, DraftParam> = {};
  for (const [key, value] of Object.entries(node.params)) {
    params[key] = fromParam(value, ids);
  }
  const draft: DraftNode = {
    uid: ids.nextUid(),
    op: node.op,
    params,
  };
  if (node.cid) draft.cid = node.cid;
  if (node.listFromArg) draft.listFromArg = node.listFromArg;
  const slots = fromSlots(node.slots, ids);
  if (slots) draft.slots = slots;
  return draft;
}

function fromMacro(node: MacroInstance, ids: DraftIds): DraftMacroNode {
  const params: Record<string, DraftParam> = {};
  for (const [key, value] of Object.entries(node.params)) {
    params[key] = fromParam(value, ids);
  }
  const draft: DraftMacroNode = {
    uid: ids.nextUid(),
    kind: 'macro',
    macroId: node.macroId,
    version: node.version,
    params,
  };
  const slots = fromSlots(node.slots, ids);
  if (slots) draft.slots = slots;
  return draft;
}

function toSlots(
  slots: Record<string, DraftComponent | DraftComponent[] | undefined> | undefined,
): ComponentNodeObject['slots'] {
  if (!slots) return undefined;
  const out: Record<string, ComponentNode | ComponentNode[] | undefined> = {};
  for (const [key, value] of Object.entries(slots)) {
    if (value === undefined) continue;
    out[key] = Array.isArray(value)
      ? value.map((child) => toComponent(child))
      : toComponent(value);
  }
  return out;
}

export function toComponent(node: DraftComponent): ComponentNode {
  if (isDraftMacro(node)) {
    const params: Record<string, ParamValue> = {};
    for (const [key, value] of Object.entries(node.params)) params[key] = toParam(value);
    const macro: MacroInstance = {
      kind: 'macro',
      macroId: node.macroId,
      version: node.version,
      params,
    };
    const slots = toSlots(node.slots);
    if (slots) macro.slots = slots;
    return macro;
  }

  const params: Record<string, ParamValue> = {};
  for (const [key, value] of Object.entries(node.params)) params[key] = toParam(value);
  const component: ComponentNodeObject = { op: node.op, params };
  if (node.cid) component.cid = node.cid;
  if (node.listFromArg) component.listFromArg = node.listFromArg;
  const slots = toSlots(node.slots);
  if (slots) component.slots = slots;
  return component;
}

// ---------- 默认节点 ----------

/** 用 shared 默认实例创建草稿节点；slot 默认子节点也会获得 uid。 */
export function createDraftDefault(
  def: ComponentDef,
  context: DefaultContext,
  ids: DraftIds,
): DraftNode {
  const component = defaultComponentNode(def, context);
  const draft = fromComponent(component, ids);
  if (isDraftMacro(draft)) throw new Error('默认实例不能是宏');
  return draft;
}

export function defOfDraft(node: DraftComponent): ComponentDef | undefined {
  if (isDraftMacro(node)) return undefined;
  return (
    getComponent('condition', node.op) ??
    getComponent('effect', node.op) ??
    getComponent('value', node.op)
  );
}

// ---------- 树操作 ----------

export function walkDraft(node: DraftComponent, visit: (node: DraftComponent) => void): void {
  visit(node);
  for (const value of Object.values(node.params)) {
    walkParam(value, visit);
  }
  for (const value of Object.values(node.slots ?? {})) {
    if (Array.isArray(value)) value.forEach((child) => walkDraft(child, visit));
    else if (value) walkDraft(value, visit);
  }
}

function walkParam(value: DraftParam, visit: (node: DraftComponent) => void): void {
  if (value.kind === 'value') walkDraft(value.node, visit);
  else if (value.kind === 'patch' || value.kind === 'args') {
    for (const inner of Object.values(value.fields)) walkParam(inner, visit);
  }
}

export function collectDrafts(roots: readonly DraftComponent[]): Map<number, DraftComponent> {
  const map = new Map<number, DraftComponent>();
  for (const root of roots) walkDraft(root, (node) => map.set(node.uid, node));
  return map;
}

export function collectDraftCids(roots: readonly DraftComponent[]): Set<string> {
  const cids = new Set<string>();
  for (const root of roots) walkDraft(root, (node) => {
    if (!isDraftMacro(node) && node.cid) cids.add(node.cid);
  });
  return cids;
}

/** 从草稿树里摘除 uid；用于参数/槽位内的值组件删除。 */
export function removeDraftComponent(roots: DraftComponent[], uid: number): DraftComponent[] {
  const prune = (node: DraftComponent): DraftComponent | null => {
    if (node.uid === uid) return null;
    for (const [key, value] of Object.entries(node.params)) {
      if (value.kind === 'value') {
        const next = prune(value.node);
        if (next === null) {
          delete node.params[key];
        } else {
          value.node = next;
        }
      } else if (value.kind === 'patch' || value.kind === 'args') {
        pruneParamGroup(value.fields, uid);
      }
    }
    for (const [key, value] of Object.entries(node.slots ?? {})) {
      if (Array.isArray(value)) {
        node.slots![key] = value.filter((child) => child.uid !== uid).map((child) => prune(child) ?? child);
      } else if (value) {
        const next = prune(value);
        if (next === null) delete node.slots![key];
        else node.slots![key] = next;
      }
    }
    return node;
  };
  return roots.map((root) => prune(root)).filter((root): root is DraftComponent => root !== null);
}

function pruneParamGroup(fields: Record<string, DraftParam>, uid: number): void {
  for (const [key, value] of Object.entries(fields)) {
    if (value.kind === 'value') {
      if (value.node.uid === uid) delete fields[key];
      else removeDraftComponent([value.node], uid);
    } else if (value.kind === 'patch' || value.kind === 'args') {
      pruneParamGroup(value.fields, uid);
    }
  }
}

/** 复制草稿子树：新 uid；可选重映射 cid 与 ref_value 引用。 */
export function cloneDraft(node: DraftComponent, ids: DraftIds, remapCid = false): DraftComponent {
  const cidMap = new Map<string, string>();
  if (remapCid) {
    walkDraft(node, (child) => {
      if (!isDraftMacro(child) && child.cid) cidMap.set(child.cid, ids.nextCid());
    });
  }
  const clone = (source: DraftComponent): DraftComponent => {
    const copy = JSON.parse(JSON.stringify(source)) as DraftComponent;
    rewrite(copy);
    return copy;
  };
  const rewrite = (target: DraftComponent): void => {
    target.uid = ids.nextUid();
    if (!isDraftMacro(target) && target.cid && cidMap.has(target.cid)) {
      target.cid = cidMap.get(target.cid);
    }
    if (!isDraftMacro(target) && target.op === 'ref_value') {
      const cidParam = target.params.cid;
      if (cidParam?.kind === 'literal' && typeof cidParam.value === 'string' && cidMap.has(cidParam.value)) {
        cidParam.value = cidMap.get(cidParam.value) as string;
      }
    }
    for (const value of Object.values(target.params)) rewriteParam(value);
    for (const value of Object.values(target.slots ?? {})) {
      if (Array.isArray(value)) value.forEach(rewrite);
      else if (value) rewrite(value);
    }
  };
  const rewriteParam = (value: DraftParam): void => {
    if (value.kind === 'value') rewrite(value.node);
    else if (value.kind === 'patch' || value.kind === 'args') {
      for (const inner of Object.values(value.fields)) rewriteParam(inner);
    }
  };
  return clone(node);
}

// ---------- 触发器转换 ----------

export function fromTriggerDef(trigger: TriggerDefV4, ids: DraftIds): DraftTrigger {
  const components = (trigger.components ?? []).map((entry) => {
    const draft = fromComponent(entry.node, ids);
    if (!isDraftMacro(draft)) draft.cid = entry.cid;
    return draft;
  });
  return {
    id: trigger.id,
    priority: trigger.priority ?? 0,
    once: trigger.once === true,
    repeatable: trigger.repeatable === true,
    when: fromComponent(trigger.when, ids),
    effects: trigger.effects.map((effect) => fromComponent(effect, ids)),
    ...(trigger.delay ? { delay: { ...trigger.delay } } : {}),
    components,
    ...(trigger.terrain ? { terrain: { ...trigger.terrain } } : {}),
  };
}

function draftCid(node: DraftComponent): string {
  if (isDraftMacro(node)) return '';
  return node.cid ?? '';
}

export function toTriggerDef(trigger: DraftTrigger): TriggerDefV4 {
  const components: ValueLibraryEntry[] = [];
  for (const component of trigger.components) {
    const cid = draftCid(component);
    if (!cid) continue;
    const node = toComponent(component);
    // 表项 cid 是仓库键；节点自身不重复携带
    if (!isMacroInstance(node)) delete node.cid;
    components.push({ cid, node });
  }
  const def: TriggerDefV4 = {
    id: trigger.id,
    when: toComponent(trigger.when),
    effects: trigger.effects.map((effect) => toComponent(effect)),
    priority: trigger.priority,
    once: trigger.once,
    repeatable: trigger.repeatable,
  };
  if (trigger.delay) def.delay = { ...trigger.delay };
  if (components.length > 0) def.components = components;
  if (trigger.terrain) def.terrain = { ...trigger.terrain };
  return def;
}

export type { ComponentDef, DefaultContext };
