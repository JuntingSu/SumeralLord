// 序列化（§10.1）：默认实例、规范化、JSON round-trip。
// ComponentNode 本身就是 JSON 形状；这里负责“合法实例 → 稳定 JSON”的规范化。
import type {
  ComponentDef,
  ComponentFamily,
  ComponentNode,
  ComponentNodeObject,
  LiteralValue,
  MacroInstance,
  ParamDef,
  ParamValue,
  TriggerDefV4,
  TriggerEntryV4,
  TriggerMacroInstance,
} from './model.js';
import { isTriggerMacroInstance } from './model.js';
import { findParam, flattenParamValues, groupParamValues, isParamActive } from './params.js';
import { componentsOf, getComponent } from './spec/registry.js';
import { gamestateParamType } from './gamestate.js';
import { parseStatePath, statePathSupported } from './state-paths.js';
import type { DefaultContext } from './types/defaults.js';
import { defaultParamValues, typeDefault } from './types/defaults.js';
import { paramSelectedType } from './types/param-type.js';
import { parseGenericTypeId } from './types/catalog.js';

export function isMacroInstance(node: ComponentNode): node is MacroInstance {
  return 'kind' in node && node.kind === 'macro';
}

/** 值组件的默认子节点；只挑无 slot 的叶子，避免递归。 */
function defaultSlotChild(kind: 'condition' | 'effect', ctx: DefaultContext): ComponentNodeObject | undefined {
  const leaf = componentsOf(kind).find((def) => !def.slots || def.slots.length === 0);
  return leaf ? defaultComponentNode(leaf, ctx) : undefined;
}

function defaultSlots(def: ComponentDef, ctx: DefaultContext): Record<string, ComponentNode | ComponentNode[]> {
  const slots: Record<string, ComponentNode | ComponentNode[]> = {};
  for (const slot of def.slots ?? []) {
    const child = defaultSlotChild(slot.slotKind, ctx);
    if (!child) continue;
    if (slot.cardinality === 'list') {
      slots[slot.name] = [child];
    } else if (!slot.optional) {
      slots[slot.name] = child;
    }
  }
  return slots;
}

/** 路径模板的参数默认值（按模板参数顺序）；无参数或不支持返回 undefined。 */
export function statePathArgDefaults(
  template: string,
  ctx: DefaultContext,
): Record<string, ParamValue> | undefined {
  const parsed = parseStatePath(template);
  if (!parsed || !statePathSupported(parsed.def) || parsed.def.params.length === 0) return undefined;
  const fields: Record<string, ParamValue> = {};
  for (const arg of parsed.def.params) {
    const argType = gamestateParamType(parsed.def, arg.name);
    if (!argType) continue;
    const value = typeDefault(argType, ctx);
    if (value !== undefined) fields[arg.name] = { kind: 'literal', value };
  }
  return Object.keys(fields).length > 0 ? fields : undefined;
}

/**
 * state_assert / state_value 的 path 依赖参数：
 * path 默认值已知时补出 args 与预期值默认。
 */
function fillPathDefaults(node: ComponentNodeObject, def: ComponentDef, ctx: DefaultContext): void {
  const pathValue = node.params.path;
  if (pathValue?.kind !== 'literal' || typeof pathValue.value !== 'string') return;
  const parsed = parseStatePath(pathValue.value);
  if (!parsed || !statePathSupported(parsed.def)) return;

  const argsDef = findParam(def, 'args');
  if (argsDef?.dynamicGroup === 'pathArgs') {
    const fields = statePathArgDefaults(pathValue.value, ctx);
    if (fields) node.params.args = { kind: 'args', fields };
  }

  const valueDef = findParam(def, 'value');
  if (valueDef && valueDef.type.kind === 'dynamic') {
    const typeId = parsed.def.type;
    const value = typeDefault(typeId, ctx);
    if (value !== undefined) node.params.value = { kind: 'literal', value };
  }
}

/** 按 spec 生成默认实例；结构节点的必填 slot 用同类叶子组件填充。 */
export function defaultComponentNode(def: ComponentDef, ctx: DefaultContext): ComponentNodeObject {
  const node: ComponentNodeObject = {
    op: def.op,
    params: defaultParamValues(def, ctx),
  };
  if (def.slots?.length) {
    node.slots = defaultSlots(def, ctx);
  }
  fillPathDefaults(node, def, ctx);
  return node;
}

function normalizeParamValue(value: ParamValue, param: ParamDef | undefined): ParamValue {
  switch (value.kind) {
    case 'modifier':
      return value;
    case 'patch':
    case 'args': {
      const fields: Record<string, ParamValue> = {};
      for (const [key, inner] of Object.entries(value.fields)) {
        fields[key] = normalizeParamValue(inner, undefined);
      }
      return { kind: value.kind, fields };
    }
    case 'value': {
      if (isMacroInstance(value.node)) return value;
      const childDef = getComponent('value', value.node.op);
      if (!childDef) return value;
      return { kind: 'value', node: normalizeComponentNode(value.node, childDef) };
    }
    case 'literal': {
      const accepted = param?.type.kind === 'static' ? param.type.accepted : [];
      const selected = param ? paramSelectedType(param) : undefined;
      const type = value.type ?? selected;
      const needsType =
        accepted.length > 1 ||
        (type !== undefined && parseGenericTypeId(type) !== null) ||
        (type !== undefined && type !== selected);
      return needsType && type
        ? { kind: 'literal', type, value: value.value }
        : { kind: 'literal', value: value.value };
    }
  }
}

function normalizeChild(node: ComponentNode, family: ComponentFamily): ComponentNode {
  if (isMacroInstance(node)) return cloneComponentNode(node);
  const def = getComponent(family, node.op);
  return def ? normalizeComponentNode(node, def) : cloneComponentNode(node);
}

function normalizeSlots(
  slots: Readonly<Record<string, ComponentNode | ComponentNode[] | undefined>>,
  def: ComponentDef,
): Record<string, ComponentNode | ComponentNode[]> {
  const out: Record<string, ComponentNode | ComponentNode[]> = {};
  for (const slot of def.slots ?? []) {
    const value = slots[slot.name];
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      out[slot.name] = value.map((child) => normalizeChild(child, slot.slotKind));
    } else {
      out[slot.name] = normalizeChild(value, slot.slotKind);
    }
  }
  return out;
}

/**
 * 规范化：展平 patch → 去未激活/未声明参数 → 补多类型 type 标签 → 重新分组。
 * 假定输入已通过实例校验；非法节点请先走 validate。
 */
export function normalizeComponentNode(node: ComponentNodeObject, def: ComponentDef): ComponentNodeObject {
  const flat = flattenParamValues(node.params);
  const active: Record<string, ParamValue> = {};
  for (const param of def.params) {
    const value = flat[param.key];
    if (!value) continue;
    if (!isParamActive(param, def, flat)) continue;
    if (param.dynamicGroup) {
      active[param.key] = value;
      continue;
    }
    active[param.key] = normalizeParamValue(value, param);
  }

  const normalized: ComponentNodeObject = {
    op: node.op,
    params: groupParamValues(def, active),
  };
  if (node.cid) normalized.cid = node.cid;
  if (node.slots && def.slots?.length) {
    normalized.slots = normalizeSlots(node.slots, def);
  }
  return normalized;
}

function cloneParamValue(value: ParamValue): ParamValue {
  switch (value.kind) {
    case 'literal':
      return { ...value };
    case 'modifier':
      return { ...value };
    case 'value':
      return { kind: 'value', node: cloneComponentNode(value.node) };
    case 'patch':
    case 'args': {
      const fields: Record<string, ParamValue> = {};
      for (const [key, inner] of Object.entries(value.fields)) {
        fields[key] = cloneParamValue(inner);
      }
      return { kind: value.kind, fields };
    }
  }
}

export function cloneComponentNode(node: ComponentNode): ComponentNode {
  if (isMacroInstance(node)) {
    const params: Record<string, ParamValue> = {};
    for (const [key, value] of Object.entries(node.params)) params[key] = cloneParamValue(value);
    const clone: MacroInstance = { ...node, params };
    if (node.slots) {
      clone.slots = {};
      for (const [key, value] of Object.entries(node.slots)) {
        clone.slots[key] = Array.isArray(value)
          ? value.map((child) => cloneComponentNode(child))
          : value
            ? cloneComponentNode(value)
            : undefined;
      }
    }
    return clone;
  }

  const params: Record<string, ParamValue> = {};
  for (const [key, value] of Object.entries(node.params)) params[key] = cloneParamValue(value);
  const clone: ComponentNodeObject = { op: node.op, params };
  if (node.cid) clone.cid = node.cid;
  if (node.slots) {
    clone.slots = {};
    for (const [key, value] of Object.entries(node.slots)) {
      clone.slots[key] = Array.isArray(value)
        ? value.map((child) => cloneComponentNode(child))
        : value
          ? cloneComponentNode(value)
          : undefined;
    }
  }
  return clone;
}

function normalizeComponentEntry(node: ComponentNode): ComponentNode {
  if (isMacroInstance(node)) return cloneComponentNode(node);
  const condition = getComponent('condition', node.op);
  if (condition) return normalizeComponentNode(node, condition);
  const value = getComponent('value', node.op);
  if (value) return normalizeComponentNode(node, value);
  return cloneComponentNode(node);
}

function normalizeNodeByFamily(node: ComponentNode, family: ComponentFamily): ComponentNode {
  if (isMacroInstance(node)) return cloneComponentNode(node);
  const def = getComponent(family, node.op);
  return def ? normalizeComponentNode(node, def) : cloneComponentNode(node);
}

/**
 * 整条触发器的结构解析：只做形状检查，不校验类型语义。
 * 地形资产等外部来源的规则先走这里，避免 validate 因缺字段抛异常。
 */
export function parseTriggerDef(raw: unknown): TriggerDefV4 {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('触发器必须是对象');
  const record = raw as Record<string, unknown>;
  if (typeof record.id !== 'string' || record.id.length === 0) throw new Error('触发器缺少 id');
  if (!Array.isArray(record.effects)) throw new Error(`触发器 ${record.id} 缺少 effects`);
  const trigger: TriggerDefV4 = {
    id: record.id,
    when: parseComponentNode(record.when),
    effects: record.effects.map((effect) => parseComponentNode(effect)),
  };
  if (record.priority !== undefined) trigger.priority = record.priority as number;
  if (record.once !== undefined) trigger.once = record.once as boolean;
  if (record.repeatable !== undefined) trigger.repeatable = record.repeatable as boolean;
  if (record.delay !== undefined) trigger.delay = record.delay as TriggerDefV4['delay'];
  if (Array.isArray(record.components)) {
    trigger.components = record.components.map((entry) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('组件表项必须是对象');
      const item = entry as Record<string, unknown>;
      if (typeof item.cid !== 'string' || item.cid.length === 0) throw new Error('组件表项缺少 cid');
      return { cid: item.cid, node: parseComponentNode(item.node) };
    });
  }
  if (record.terrain !== undefined) trigger.terrain = record.terrain as TriggerDefV4['terrain'];
  return trigger;
}

/** 整条触发器规范化；假定实例已通过校验。 */
export function normalizeTriggerDef(trigger: TriggerDefV4): TriggerDefV4 {
  const normalized: TriggerDefV4 = {
    id: trigger.id,
    when: normalizeNodeByFamily(trigger.when, 'condition'),
    effects: trigger.effects.map((effect) => normalizeNodeByFamily(effect, 'effect')),
  };
  if (trigger.priority !== undefined) normalized.priority = trigger.priority;
  if (trigger.once !== undefined) normalized.once = trigger.once;
  if (trigger.repeatable !== undefined) normalized.repeatable = trigger.repeatable;
  if (trigger.delay !== undefined) normalized.delay = { ...trigger.delay };
  if (trigger.components?.length) {
    normalized.components = trigger.components.map((entry) => ({
      cid: entry.cid,
      node: normalizeComponentEntry(entry.node),
    }));
  }
  if (trigger.terrain !== undefined) normalized.terrain = { ...trigger.terrain };
  return normalized;
}

function cloneTriggerMacroInstance(instance: TriggerMacroInstance): TriggerMacroInstance {
  const params: Record<string, ParamValue> = {};
  for (const [key, value] of Object.entries(instance.params)) params[key] = cloneParamValue(value);
  const clone: TriggerMacroInstance = {
    kind: 'triggerMacro',
    id: instance.id,
    macroId: instance.macroId,
    version: instance.version,
    params,
  };
  if (instance.slots) {
    clone.slots = {};
    for (const [key, value] of Object.entries(instance.slots)) {
      clone.slots[key] = Array.isArray(value)
        ? value.map((child) => cloneComponentNode(child))
        : value
          ? cloneComponentNode(value)
          : undefined;
    }
  }
  return clone;
}

/** 触发器条目规范化：普通触发器走 v4 规范化，组合实例深拷贝。 */
export function normalizeTriggerEntry(entry: TriggerEntryV4): TriggerEntryV4 {
  return isTriggerMacroInstance(entry) ? cloneTriggerMacroInstance(entry) : normalizeTriggerDef(entry);
}

/** 地图触发器列表整体规范化。 */
export function normalizeTriggerEntries(entries: readonly TriggerEntryV4[]): TriggerEntryV4[] {
  return entries.map((entry) => normalizeTriggerEntry(entry));
}

/** 触发器条目结构解析：只做形状检查，组合实例原样深拷贝。 */
export function parseTriggerEntry(raw: unknown): TriggerEntryV4 {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const record = raw as Record<string, unknown>;
    if (record.kind === 'triggerMacro') {
      if (typeof record.id !== 'string' || record.id.length === 0) throw new Error('组合实例缺少 id');
      if (typeof record.macroId !== 'string' || typeof record.version !== 'number') {
        throw new Error(`组合实例 ${record.id} 缺少 macroId/version`);
      }
      const params: Record<string, ParamValue> = {};
      for (const [key, value] of Object.entries((record.params ?? {}) as Record<string, unknown>)) {
        params[key] = assertParamValue(value);
      }
      const instance: TriggerMacroInstance = {
        kind: 'triggerMacro',
        id: record.id,
        macroId: record.macroId,
        version: record.version,
        params,
      };
      if (record.slots && typeof record.slots === 'object') {
        const slots: Record<string, ComponentNode | ComponentNode[]> = {};
        for (const [key, value] of Object.entries(record.slots as Record<string, unknown>)) {
          if (Array.isArray(value)) slots[key] = value.map((child) => assertComponentNode(child));
          else if (value !== undefined) slots[key] = assertComponentNode(value);
        }
        instance.slots = slots;
      }
      return instance;
    }
  }
  return parseTriggerDef(raw);
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
      const inner = record[key];
      if (inner !== undefined) out[key] = canonicalize(inner);
    }
    return out;
  }
  return value;
}

/** 稳定 JSON：对象键排序，丢弃 undefined。 */
export function componentToJson(node: ComponentNode): string {
  return JSON.stringify(canonicalize(node));
}

function assertParamValue(raw: unknown): ParamValue {
  if (!raw || typeof raw !== 'object') throw new Error('参数值必须是对象');
  const record = raw as Record<string, unknown>;
  const kind = record.kind;
  if (kind === 'literal') {
    if (!('value' in record)) throw new Error('literal 缺少 value');
    const literal: { kind: 'literal'; type?: string; value: LiteralValue } = {
      kind: 'literal',
      value: record.value as LiteralValue,
    };
    if (typeof record.type === 'string') literal.type = record.type;
    return literal;
  }
  if (kind === 'value') {
    return { kind: 'value', node: assertComponentNode(record.node) };
  }
  if (kind === 'modifier') {
    if (record.modifier !== 'unchanged' && record.modifier !== 'flipped') {
      throw new Error('未知修饰符');
    }
    return { kind: 'modifier', modifier: record.modifier };
  }
  if (kind === 'patch' || kind === 'args') {
    if (!record.fields || typeof record.fields !== 'object') throw new Error(`${kind} 缺少 fields`);
    const fields: Record<string, ParamValue> = {};
    for (const [key, inner] of Object.entries(record.fields as Record<string, unknown>)) {
      fields[key] = assertParamValue(inner);
    }
    return { kind, fields };
  }
  throw new Error(`未知参数值 kind: ${String(kind)}`);
}

function assertComponentNode(raw: unknown): ComponentNode {
  if (!raw || typeof raw !== 'object') throw new Error('组件节点必须是对象');
  const record = raw as Record<string, unknown>;
  if (record.kind === 'macro') {
    if (typeof record.macroId !== 'string' || typeof record.version !== 'number') {
      throw new Error('宏实例缺少 macroId/version');
    }
    const params: Record<string, ParamValue> = {};
    for (const [key, value] of Object.entries((record.params ?? {}) as Record<string, unknown>)) {
      params[key] = assertParamValue(value);
    }
    return { kind: 'macro', macroId: record.macroId, version: record.version, params };
  }
  if (typeof record.op !== 'string') throw new Error('组件节点缺少 op');
  if (!record.params || typeof record.params !== 'object') throw new Error('组件节点缺少 params');
  const params: Record<string, ParamValue> = {};
  for (const [key, value] of Object.entries(record.params as Record<string, unknown>)) {
    params[key] = assertParamValue(value);
  }
  const node: ComponentNodeObject = { op: record.op, params };
  if (typeof record.cid === 'string') node.cid = record.cid;
  if (record.slots && typeof record.slots === 'object') {
    const slots: Record<string, ComponentNode | ComponentNode[] | undefined> = {};
    for (const [key, value] of Object.entries(record.slots as Record<string, unknown>)) {
      if (Array.isArray(value)) slots[key] = value.map((child) => assertComponentNode(child));
      else if (value !== undefined) slots[key] = assertComponentNode(value);
    }
    node.slots = slots;
  }
  return node;
}

/** 结构解析；语义与类型校验由 validate/instance 负责。 */
export function parseComponentNode(json: string | unknown): ComponentNode {
  return assertComponentNode(typeof json === 'string' ? JSON.parse(json) : json);
}
