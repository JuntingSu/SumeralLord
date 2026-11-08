// 触发器值组件：结构判定、列表性传播与深度计算。
// 值组件的运行时求值在 reducer/conditions 中；这里只放纯结构工具，供校验与编辑器共用。
import { parseStatePathTemplate } from './state.js';
import type { StateValueKind } from './state.js';
import type { TriggerAssertFilter, TriggerParamRef, TriggerPathArg, TriggerValueExpr } from './types.js';

export type TriggerStateValueRef = {
  gamestate: string;
  at?: 'current' | 'before';
  args?: Record<string, TriggerPathArg>;
};

export type TriggerConditionValueRef = { ref: string };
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
  if (isAnyPathArg(arg) || isConditionValueRef(arg) || isListValueRef(arg) || isAssertValueRef(arg)) {
    return true;
  }
  if (isStateValueRef(arg)) return valueRefIsList(arg);
  return false;
}

/** 值组件是否为列表值（引用值 / 列表值 / 条件列表值 / 带列表参数的 state 值） */
export function valueRefIsList(ref: TriggerParamRef): boolean {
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
  if (isConditionValueRef(arg)) return 1;
  if (isAssertValueRef(arg)) return 1 + assertArgsDepth(arg.assert);
  if (isListValueRef(arg)) {
    return 1 + Math.max(0, ...arg.list.map((item) => valueExprDepth(item)));
  }
  if (isStateValueRef(arg)) {
    return 1 + Math.max(0, ...Object.values(arg.args ?? {}).map((item) => pathArgDepth(item)));
  }
  return 0;
}

function assertArgsDepth(assert: TriggerAssertFilter): number {
  return Math.max(0, ...Object.values(assert.args ?? {}).map((item) => pathArgDepth(item)));
}

/** 值表达式深度（字面量 0；每层 state/list/ref/assert 节点 +1） */
export function valueExprDepth(expr: TriggerValueExpr): number {
  if (expr === null || typeof expr !== 'object') return 0;
  if (isConditionValueRef(expr)) return 1;
  if (isAssertValueRef(expr)) return 1 + assertArgsDepth(expr.assert);
  if (isListValueRef(expr)) {
    return 1 + Math.max(0, ...expr.list.map((item) => valueExprDepth(item)));
  }
  if (isStateValueRef(expr)) {
    return 1 + Math.max(0, ...Object.values(expr.args ?? {}).map((item) => pathArgDepth(item)));
  }
  return 0;
}

export function valueRefDepth(ref: TriggerParamRef): number {
  return valueExprDepth(ref);
}
