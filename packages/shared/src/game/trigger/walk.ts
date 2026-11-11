// 触发器结构遍历工具：集中处理 if 分支与“值里装条件”的递归，避免各模块漏改。
import type {
  TriggerAssertFilter,
  TriggerCondition,
  TriggerEffect,
  TriggerParamRef,
} from './types.js';
import { isConditionExprValueRef } from './values.js';

/** 深度优先遍历效果树（含 if 的 then/else） */
export function forEachEffect(
  effects: readonly TriggerEffect[],
  fn: (effect: TriggerEffect) => void,
): void {
  for (const effect of effects) {
    if (!effect || typeof effect !== 'object') continue;
    fn(effect);
    if (effect.op === 'if') {
      if (Array.isArray(effect.then)) forEachEffect(effect.then, fn);
      if (Array.isArray(effect.else)) forEachEffect(effect.else, fn);
    }
  }
}

/** 深度优先遍历条件树（含 if 的 then/else） */
export function forEachCondition(
  cond: TriggerCondition,
  fn: (cond: TriggerCondition) => void,
): void {
  fn(cond);
  if (cond.op === 'and' || cond.op === 'or') {
    for (const item of cond.items) forEachCondition(item, fn);
  } else if (cond.op === 'not') {
    forEachCondition(cond.item, fn);
  } else if (cond.op === 'if') {
    forEachCondition(cond.then, fn);
    if (cond.else) forEachCondition(cond.else, fn);
  }
}

/**
 * 只遍历某条件节点自身携带的值组件（refs / state_assert.args），不进入子条件，
 * 也不进入内联条件值的内部。
 */
export function walkConditionOwnValues(
  cond: TriggerCondition,
  visit: (ref: TriggerParamRef) => void,
): void {
  if (cond.refs) {
    for (const ref of Object.values(cond.refs)) walkValueRefsShallow(ref, visit);
  }
  if (cond.op === 'state_assert' && cond.args) {
    for (const arg of Object.values(cond.args)) walkValueRefsShallow(arg, visit);
  }
}

/** 遍历条件树里所有值组件（含分支与内联条件值的内部结构） */
export function walkConditionValues(
  cond: TriggerCondition,
  visit: (ref: TriggerParamRef) => void,
): void {
  walkConditionOwnValues(cond, visit);
  // 内联条件值内部的值组件（不含 B 引用自身，避免重复回调）
  walkConditionOwnValues(cond, (ref) => {
    if (isConditionExprValueRef(ref)) walkConditionValues(ref.condition, visit);
  });
  if (cond.op === 'and' || cond.op === 'or') {
    for (const item of cond.items) walkConditionValues(item, visit);
  } else if (cond.op === 'not') {
    walkConditionValues(cond.item, visit);
  } else if (cond.op === 'if') {
    walkConditionValues(cond.then, visit);
    if (cond.else) walkConditionValues(cond.else, visit);
  }
}

/**
 * 遍历一个值组件内部的所有引用值。
 * - {ref_bool} / {ref}：作为引用回调
 * - {condition}：回调自身，并进入内联条件树
 * - {list} / {assert.args} / {gamestate.args}：递归
 */
export function walkValueRefs(
  value: unknown,
  visit: (ref: TriggerParamRef) => void,
): void {
  walkValueRefsShallow(value, (ref, condition) => {
    visit(ref);
    if (condition) walkConditionValues(condition, visit);
  });
}

/** 浅层遍历：遇到内联条件值时回调自身，但不进入其内部 */
export function walkValueRefsDirect(
  value: unknown,
  visit: (ref: TriggerParamRef, condition?: TriggerCondition) => void,
): void {
  walkValueRefsShallow(value, visit);
}

function walkValueRefsShallow(
  value: unknown,
  visit: (ref: TriggerParamRef, condition?: TriggerCondition) => void,
): void {
  if (!value || typeof value !== 'object') return;
  const obj = value as Record<string, unknown>;
  if (typeof obj.ref_bool === 'string' || typeof obj.ref === 'string') {
    visit(obj as TriggerParamRef);
    return;
  }
  if (isConditionExprValueRef(obj)) {
    visit(obj as TriggerParamRef, obj.condition);
    return;
  }
  if (Array.isArray(obj.list)) {
    for (const item of obj.list) walkValueRefsShallow(item, visit);
    return;
  }
  if (obj.assert && typeof obj.assert === 'object') {
    const args = (obj.assert as TriggerAssertFilter).args;
    if (args) for (const arg of Object.values(args)) walkValueRefsShallow(arg, visit);
    return;
  }
  if (typeof obj.gamestate === 'string') {
    const args = (obj as { args?: Record<string, unknown> }).args;
    if (args) for (const arg of Object.values(args)) walkValueRefsShallow(arg, visit);
  }
}

/** 效果树中的绑定路径：顶层 0、1…；分支 0.then、0.else；ref 为 0.refs.test */
export function effectPath(prefix: string, index: number): string {
  return prefix ? `${prefix}.${index}` : String(index);
}

export function effectBranchPath(prefix: string, branch: 'then' | 'else'): string {
  return `${prefix}.${branch}`;
}

export function effectRefPath(effectPathValue: string, key: string): string {
  return `${effectPathValue}.refs.${key}`;
}
