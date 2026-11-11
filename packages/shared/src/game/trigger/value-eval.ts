// 触发器值组件求值：当前/前态值、变量、引用值、列表值、动态路径参数。
// 纯函数；reducer（效果）与 conditions（条件）通过 ValueEvalEnv 提供状态与筛选列表来源。
import type { GameState } from '../types.js';
import { fillStatePath, parseStatePathTemplate } from './state.js';
import type { StateValueKind } from './state.js';
import type {
  TriggerAssertFilter,
  TriggerCondition,
  TriggerFilterList,
  TriggerParamRef,
  TriggerPathArg,
  TriggerValueExpr,
  TriggerValueType,
} from './types.js';
import type { TriggerParamKind } from './params.js';
import { filterTypeOfKind } from './params.js';
import { compareValues, normalizeExpected } from './compare.js';
import {
  MAX_VALUE_DEPTH,
  isAssertValueRef,
  isBoolValueRef,
  isConditionExprValueRef,
} from './values.js';
import { forEachEffect } from './walk.js';

export type EvalScalar = number | string | boolean | null;

export type EvalValue =
  | { kind: 'scalar'; value: EvalScalar }
  | {
      kind: 'list';
      type: StateValueKind | TriggerValueType;
      values: EvalScalar[];
    };

export interface ValueEvalEnv {
  state: GameState;
  /** 解析具体 state 路径；at=before 时从上一态读取 */
  resolveState: (path: string, at: 'current' | 'before') => unknown;
  /** 解析条件筛选列表（引用值） */
  resolveRef: (cid: string) => TriggerFilterList | undefined;
  /** 解析条件布尔引用（A）；可选以兼容旧测试桩 */
  resolveBoolRef?: (cid: string) => boolean | undefined;
  /** 求值内联条件（B）；可选以兼容旧测试桩 */
  resolveCondition?: (cond: TriggerCondition) => boolean | undefined;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isStateRef(v: unknown): v is { gamestate: string; at?: 'current' | 'before'; args?: Record<string, TriggerPathArg> } {
  return isRecord(v) && typeof v.gamestate === 'string';
}

function isListRef(v: unknown): v is { ref: string } {
  return isRecord(v) && typeof v.ref === 'string';
}

function isListValue(v: unknown): v is { list: TriggerValueExpr[] } {
  return isRecord(v) && Array.isArray(v.list);
}

function isAnyArg(v: unknown): v is { any: true } {
  return isRecord(v) && v.any === true;
}

function pathArgKind(key: string): TriggerParamKind | null {
  if (key === 'seat' || key === 'tile' || key === 'trigger' || key === 'text' || key === 'var') {
    return key;
  }
  return null;
}

function textIdsOfState(state: GameState): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (id: unknown) => {
    if (typeof id !== 'string' || !id || seen.has(id)) return;
    seen.add(id);
    out.push(id);
  };
  for (const trigger of state.triggers) {
    forEachEffect(trigger.effects, (effect) => {
      if (
        effect.op === 'show_text' ||
        effect.op === 'show_choice_text' ||
        effect.op === 'hide_text'
      ) {
        add(effect.text_id);
      }
    });
  }
  for (const id of Object.keys(state.triggerRuntime?.visibleTexts ?? {})) add(id);
  for (const id of Object.keys(state.triggerRuntime?.choiceValues ?? {})) add(id);
  return out;
}

function varIdsOfState(state: GameState): string[] {
  const set = new Set<string>();
  for (const trigger of state.triggers) {
    forEachEffect(trigger.effects, (effect) => {
      if (effect.op === 'declare' && effect.var_id) set.add(effect.var_id);
    });
  }
  for (const id of Object.keys(state.triggerRuntime?.numberVars ?? {})) set.add(id);
  return [...set].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** any 筛选变量的取值域 */
export function domainValues(state: GameState, type: TriggerValueType): Array<number | string> {
  if (type === 'int') return [];
  if (type === 'tile') {
    return Array.from({ length: state.rows * state.columns }, (_, i) => i);
  }
  if (type === 'seat') {
    return [...state.forces].map((f) => f.seat).sort((a, b) => a - b);
  }
  if (type === 'trigger') return state.triggers.map((t) => t.id);
  if (type === 'text') return textIdsOfState(state);
  return varIdsOfState(state);
}

/** 去重 + 规范排序：数字升序；trigger/text 保持声明顺序；其余字典序 */
export function canonicalValues(
  type: StateValueKind | TriggerValueType,
  values: EvalScalar[],
  state: GameState,
): EvalScalar[] {
  const triggerOrder = new Map(state.triggers.map((t, i) => [t.id, i]));
  const textOrder = new Map(textIdsOfState(state).map((id, i) => [id, i]));
  const unique = new Map<string, EvalScalar>();
  for (const value of values) {
    if (value === undefined || value === null) continue;
    unique.set(String(value), value);
  }
  return [...unique.values()].sort((a, b) => {
    if (type === 'trigger') {
      return (triggerOrder.get(String(a)) ?? 0) - (triggerOrder.get(String(b)) ?? 0);
    }
    if (type === 'text') {
      return (textOrder.get(String(a)) ?? 0) - (textOrder.get(String(b)) ?? 0);
    }
    if (type === 'bool' || type === 'textVisible') {
      return (a ? 1 : 0) - (b ? 1 : 0);
    }
    const na = Number(a);
    const nb = Number(b);
    if (!Number.isNaN(na) && !Number.isNaN(nb)) return na - nb;
    return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
  });
}

function evaluateStateValue(
  ref: { gamestate: string; at?: 'current' | 'before'; args?: Record<string, TriggerPathArg> },
  env: ValueEvalEnv,
  depth: number,
): EvalValue | undefined {
  if (depth > MAX_VALUE_DEPTH) return undefined;
  const def = parseStatePathTemplate(ref.gamestate);
  if (!def) return undefined;
  const at = ref.at === 'before' ? 'before' : 'current';
  const isTemplate = ref.gamestate.includes('{');
  if (!isTemplate) {
    const value = env.resolveState(ref.gamestate, at);
    if (value === undefined) return undefined;
    return { kind: 'scalar', value: value as EvalScalar };
  }
  if (!ref.args || def.params.some((p) => !Object.prototype.hasOwnProperty.call(ref.args!, p))) {
    return undefined;
  }
  const args: Array<{ key: string; value: EvalValue }> = [];
  for (const p of def.params) {
    const kind = pathArgKind(p);
    if (!kind) return undefined;
    const value = evaluatePathArg(ref.args[p], kind, env, depth + 1);
    if (!value) return undefined;
    args.push({ key: p, value });
  }
  const hasList = args.some((a) => a.value.kind === 'list');
  if (!hasList) {
    const filled: Record<string, string> = {};
    for (const a of args) {
      if (a.value.kind !== 'scalar') return undefined;
      filled[a.key] = String(a.value.value);
    }
    const value = env.resolveState(fillStatePath(def.template, filled), at);
    if (value === undefined) return undefined;
    return { kind: 'scalar', value: value as EvalScalar };
  }

  const filledPaths: string[] = [];
  const walk = (index: number, filled: Record<string, string>) => {
    if (index >= args.length) {
      filledPaths.push(fillStatePath(def.template, filled));
      return;
    }
    const { key, value } = args[index];
    if (value.kind === 'list') {
      for (const item of value.values) walk(index + 1, { ...filled, [key]: String(item) });
    } else {
      walk(index + 1, { ...filled, [key]: String(value.value) });
    }
  };
  walk(0, {});
  const values: EvalScalar[] = [];
  for (const path of filledPaths) {
    const value = env.resolveState(path, at);
    if (value !== undefined) values.push(value as EvalScalar);
  }
  return { kind: 'list', type: def.kind, values: canonicalValues(def.kind, values, env.state) };
}

/**
 * 条件列表值：内嵌断言按一个列表参数筛选候选值。
 * 候选来自 any / 引用 / 列表 / 带列表参数的 state 值；其余参数必须是标量。
 */
function evaluateAssertList(
  filter: TriggerAssertFilter,
  expectedType: TriggerValueType | null,
  env: ValueEvalEnv,
  depth: number,
): EvalValue | undefined {
  if (depth > MAX_VALUE_DEPTH) return undefined;
  const def = parseStatePathTemplate(filter.path);
  if (!def || def.params.length === 0) return undefined;
  if (!isRecord(filter.args)) return undefined;
  if (def.params.some((p) => !Object.prototype.hasOwnProperty.call(filter.args, p))) return undefined;

  const scalars: Record<string, string> = {};
  let filterKey: string | null = null;
  let filterValues: EvalScalar[] | null = null;
  let filterType: TriggerValueType | null = null;

  for (const p of def.params) {
    const kind = pathArgKind(p);
    if (!kind) return undefined;
    const arg = evaluatePathArg(filter.args[p], kind, env, depth + 1);
    if (!arg) return undefined;
    if (arg.kind === 'list') {
      if (filterKey !== null) return undefined; // 只允许一个筛选参数
      const type = filterTypeOfKind(kind);
      if (!type) return undefined;
      if (expectedType !== null && type !== expectedType) return undefined;
      filterKey = p;
      filterValues = arg.values;
      filterType = type;
      continue;
    }
    scalars[p] = String(arg.value);
  }
  if (filterKey === null || filterValues === null || filterType === null) return undefined;

  let expected: unknown;
  if (filter.value_ref !== undefined) {
    expected = env.resolveState(filter.value_ref, 'current');
    if (expected === undefined) return undefined;
  } else if (filter.value === undefined) {
    return undefined;
  } else {
    const normalized = normalizeExpected(env.state, def.kind, filter.value);
    if (!normalized.ok) return undefined;
    expected = normalized.value;
  }

  const passed: EvalScalar[] = [];
  for (const candidate of filterValues) {
    if (typeof candidate !== 'number' && typeof candidate !== 'string') continue;
    const path = fillStatePath(def.template, { ...scalars, [filterKey]: String(candidate) });
    const actual = env.resolveState(path, 'current');
    if (actual === undefined) continue;
    if (compareValues(actual, expected, filter.cmp)) passed.push(candidate);
  }
  return { kind: 'list', type: filterType, values: canonicalValues(filterType, passed, env.state) };
}

function evaluateList(
  items: TriggerValueExpr[],
  elementKind: TriggerParamKind,
  env: ValueEvalEnv,
  depth: number,
): EvalValue | undefined {
  if (depth > MAX_VALUE_DEPTH) return undefined;
  const type = filterTypeOfKind(elementKind);
  if (!type) return undefined;
  const values: EvalScalar[] = [];
  for (const item of items) {
    if (item === null || typeof item !== 'object') {
      values.push(item);
      continue;
    }
    if (isListRef(item)) {
      const list = env.resolveRef(item.ref);
      if (!list || list.type !== type) return undefined;
      values.push(...list.values);
      continue;
    }
    if (isListValue(item)) {
      const value = evaluateList(item.list, elementKind, env, depth + 1);
      if (!value || value.kind !== 'list') return undefined;
      values.push(...value.values);
      continue;
    }
    if (isAssertValueRef(item)) {
      const value = evaluateAssertList(item.assert, type, env, depth + 1);
      if (!value || value.kind !== 'list') return undefined;
      values.push(...value.values);
      continue;
    }
    if (isStateRef(item)) {
      const value = evaluateStateValue(item, env, depth + 1);
      if (!value) return undefined;
      if (value.kind === 'scalar') values.push(value.value);
      else values.push(...value.values);
      continue;
    }
    return undefined; // any 不允许作为列表元素
  }
  return { kind: 'list', type, values: canonicalValues(type, values, env.state) };
}

export function evaluatePathArg(
  arg: TriggerPathArg,
  kind: TriggerParamKind,
  env: ValueEvalEnv,
  depth = 0,
): EvalValue | undefined {
  if (depth > MAX_VALUE_DEPTH) return undefined;
  if (isBoolValueRef(arg) || isConditionExprValueRef(arg)) return undefined;
  if (isAnyArg(arg)) {
    const type = filterTypeOfKind(kind);
    if (!type) return undefined;
    return { kind: 'list', type, values: domainValues(env.state, type) };
  }
  if (isListRef(arg)) {
    const type = filterTypeOfKind(kind);
    if (!type) return undefined;
    const list = env.resolveRef(arg.ref);
    if (!list || list.type !== type) return undefined;
    return { kind: 'list', type, values: canonicalValues(type, list.values, env.state) };
  }
  if (isListValue(arg)) {
    return evaluateList(arg.list, kind, env, depth + 1);
  }
  if (isAssertValueRef(arg)) {
    return evaluateAssertList(arg.assert, filterTypeOfKind(kind), env, depth + 1);
  }
  if (isStateRef(arg)) {
    return evaluateStateValue(arg, env, depth + 1);
  }
  return { kind: 'scalar', value: arg as EvalScalar };
}

export function evaluateValueRef(
  ref: TriggerParamRef,
  kind: TriggerParamKind,
  env: ValueEvalEnv,
  depth = 0,
): EvalValue | undefined {
  if (depth > MAX_VALUE_DEPTH) return undefined;
  if (isBoolValueRef(ref)) {
    if (kind !== 'bool') return undefined;
    const value = env.resolveBoolRef?.(ref.ref_bool);
    return typeof value === 'boolean' ? { kind: 'scalar', value } : undefined;
  }
  if (isConditionExprValueRef(ref)) {
    if (kind !== 'bool') return undefined;
    const value = env.resolveCondition?.(ref.condition);
    return typeof value === 'boolean' ? { kind: 'scalar', value } : undefined;
  }
  if (isListRef(ref)) {
    const type = filterTypeOfKind(kind);
    if (!type) return undefined;
    const list = env.resolveRef(ref.ref);
    if (!list || list.type !== type) return undefined;
    return { kind: 'list', type, values: canonicalValues(type, list.values, env.state) };
  }
  if (isListValue(ref)) {
    return evaluateList(ref.list, kind, env, depth + 1);
  }
  if (isAssertValueRef(ref)) {
    return evaluateAssertList(ref.assert, filterTypeOfKind(kind), env, depth + 1);
  }
  if (isStateRef(ref)) {
    return evaluateStateValue(ref, env, depth + 1);
  }
  return undefined;
}
