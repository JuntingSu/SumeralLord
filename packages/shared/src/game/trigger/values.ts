// 触发器值组件：结构判定、列表性传播与深度计算。
// 值组件的运行时求值在 reducer/conditions 中；这里只放纯结构工具，供校验与编辑器共用。
import { parseStatePathTemplate } from './state.js';
import type { StateValueKind } from './state.js';
import type {
  TriggerAssertFilter,
  TriggerCondition,
  TriggerConditionValue,
  TriggerParamRef,
  TriggerPathArg,
  TriggerValueExpr,
} from './types.js';

/** 值组件/内联条件嵌套深度上限 */
export const MAX_VALUE_DEPTH = 5;

export type TriggerStateValueRef = {
  gamestate: string;
  at?: 'current' | 'before';
  args?: Record<string, TriggerPathArg>;
};

export type TriggerConditionValueRef = { ref: string };
export type TriggerBoolValueRef = { ref_bool: string };
export type TriggerListValueRef = { list: TriggerValueExpr[] };
export type TriggerAssertValueRef = { assert: TriggerAssertFilter };

export function isStateValueRef(value: unknown): value is TriggerStateValueRef {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as { gamestate?: unknown }).gamestate === 'string'
  );
}

export function isConditionValueRef(value: unknown): value is TriggerConditionValueRef {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as { ref?: unknown }).ref === 'string'
  );
}

/** 条件布尔引用：引用已有 cid 的 pass */
export function isBoolValueRef(value: unknown): value is TriggerBoolValueRef {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as { ref_bool?: unknown }).ref_bool === 'string'
  );
}

/** 内联条件值：一棵条件表达式，取其 pass */
export function isConditionExprValueRef(value: unknown): value is TriggerConditionValue {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const cond = (value as { condition?: unknown }).condition;
  return (
    typeof cond === 'object' &&
    cond !== null &&
    !Array.isArray(cond) &&
    typeof (cond as { op?: unknown }).op === 'string'
  );
}

export function isListValueRef(value: unknown): value is TriggerListValueRef {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Array.isArray((value as { list?: unknown }).list)
  );
}

export function isAnyPathArg(value: unknown): value is { any: true } {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    (value as { any?: unknown }).any === true
  );
}

/** 条件列表值：内嵌断言，按断言筛选出列表 */
export function isAssertValueRef(value: unknown): value is TriggerAssertValueRef {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const assert = (value as { assert?: unknown }).assert;
  return (
    typeof assert === 'object' &&
    assert !== null &&
    !Array.isArray(assert) &&
    typeof (assert as { path?: unknown }).path === 'string'
  );
}

/** 路径参数是否会让父值变成列表：any / 引用 / 列表 / 条件列表 / 带列表参数的 state 值 */
export function pathArgIsListValued(arg: unknown): boolean {
  if (isBoolValueRef(arg) || isConditionExprValueRef(arg)) return false;
  if (isAnyPathArg(arg) || isConditionValueRef(arg) || isListValueRef(arg) || isAssertValueRef(arg)) {
    return true;
  }
  if (isStateValueRef(arg)) return valueRefIsList(arg);
  return false;
}

/** 值组件是否为列表值（引用值 / 列表值 / 条件列表值 / 带列表参数的 state 值） */
export function valueRefIsList(ref: TriggerParamRef): boolean {
  if (isBoolValueRef(ref) || isConditionExprValueRef(ref)) return false;
  if (isConditionValueRef(ref) || isListValueRef(ref) || isAssertValueRef(ref)) return true;
  if (isStateValueRef(ref)) {
    return Object.values(ref.args ?? {}).some((arg) => pathArgIsListValued(arg));
  }
  return false;
}

/** 值组件的 state 路径 kind；引用值/列表值返回 null */
export function stateValueRefKind(ref: TriggerParamRef): StateValueKind | null {
  if (!isStateValueRef(ref)) return null;
  return parseStatePathTemplate(ref.gamestate)?.kind ?? null;
}

/** 路径参数深度（字面量/any 为 0） */
export function pathArgDepth(arg: TriggerPathArg): number {
  return argDepth(arg, 0);
}

function argDepth(arg: TriggerPathArg, depth: number): number {
  if (depth > MAX_VALUE_DEPTH) return depth;
  if (isBoolValueRef(arg)) return depth + 1;
  if (isConditionExprValueRef(arg)) return conditionDepth(arg.condition, depth + 1);
  if (isConditionValueRef(arg)) return depth + 1;
  if (isAssertValueRef(arg)) return assertArgsDepth(arg.assert, depth + 1);
  if (isListValueRef(arg)) {
    return depth + 1 + Math.max(0, ...arg.list.map((item) => exprDepth(item, depth + 1)));
  }
  if (isStateValueRef(arg)) {
    return depth + 1 + Math.max(0, ...Object.values(arg.args ?? {}).map((item) => argDepth(item, depth + 1)));
  }
  return depth;
}

function assertArgsDepth(assert: TriggerAssertFilter, depth: number): number {
  if (depth > MAX_VALUE_DEPTH) return depth;
  return depth + Math.max(0, ...Object.values(assert.args ?? {}).map((item) => argDepth(item, depth + 1)));
}

/** 值表达式深度（字面量 0；每层 state/list/ref/assert/condition 节点 +1） */
export function valueExprDepth(expr: TriggerValueExpr): number {
  return exprDepth(expr, 0);
}

function exprDepth(expr: TriggerValueExpr, depth: number): number {
  if (depth > MAX_VALUE_DEPTH) return depth;
  if (expr === null || typeof expr !== 'object') return depth;
  if (isBoolValueRef(expr)) return depth + 1;
  if (isConditionExprValueRef(expr)) return conditionDepth(expr.condition, depth + 1);
  if (isConditionValueRef(expr)) return depth + 1;
  if (isAssertValueRef(expr)) return assertArgsDepth(expr.assert, depth + 1);
  if (isListValueRef(expr)) {
    return depth + 1 + Math.max(0, ...expr.list.map((item) => exprDepth(item, depth + 1)));
  }
  if (isStateValueRef(expr)) {
    return depth + 1 + Math.max(0, ...Object.values(expr.args ?? {}).map((item) => argDepth(item, depth + 1)));
  }
  return depth;
}

export function valueRefDepth(ref: TriggerParamRef): number {
  return refDepth(ref, 0);
}

function refDepth(ref: TriggerParamRef, depth: number): number {
  return exprDepth(ref, depth);
}

/** 内联条件树的深度（含 refs 里的嵌套值组件） */
export function conditionValueDepth(cond: TriggerCondition): number {
  return conditionDepth(cond, 0);
}

function conditionDepth(cond: TriggerCondition, depth: number): number {
  if (depth > MAX_VALUE_DEPTH) return depth;
  let max = depth;
  if (cond.op === 'and' || cond.op === 'or') {
    for (const item of cond.items) max = Math.max(max, conditionDepth(item, depth + 1));
  } else if (cond.op === 'not') {
    max = Math.max(max, conditionDepth(cond.item, depth + 1));
  } else if (cond.op === 'if') {
    max = Math.max(max, conditionDepth(cond.then, depth + 1));
    if (cond.else) max = Math.max(max, conditionDepth(cond.else, depth + 1));
  }
  for (const ref of Object.values(cond.refs ?? {})) {
    max = Math.max(max, refDepth(ref, depth + 1));
  }
  if (cond.op === 'state_assert' && cond.args) {
    for (const arg of Object.values(cond.args)) max = Math.max(max, argDepth(arg, depth + 1));
  }
  return max;
}
