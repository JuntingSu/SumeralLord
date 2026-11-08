// 断言比较的共用实现：条件树 state_assert 与值组件内嵌断言必须保持同一语义。
import type { GameState } from '../types.js';
import type { StateValueKind } from './state.js';

/** 比较实际值与预期值；大小比较仅在双方都是数字时成立 */
export function compareValues(actual: unknown, expected: unknown, cmp: string): boolean {
  if (cmp === '=') return actual === expected;
  if (cmp === '!=') return actual !== expected;
  if (typeof actual !== 'number' || typeof expected !== 'number') return false;
  switch (cmp) {
    case '>':
      return actual > expected;
    case '<':
      return actual < expected;
    case '>=':
      return actual >= expected;
    case '<=':
      return actual <= expected;
  }
  return false;
}

/**
 * 断言预期值归一：seat / owner 路径上的 'player' 解析为当前受控势力。
 * 无法解析（玩家未控制任何势力）时 ok=false，断言不成立。
 */
export function normalizeExpected(
  state: GameState,
  kind: StateValueKind,
  expected: unknown,
): { ok: boolean; value: unknown } {
  if (expected === 'player' && (kind === 'seat' || kind === 'owner')) {
    if (state.controlledSeat === null) return { ok: false, value: undefined };
    return { ok: true, value: state.controlledSeat };
  }
  return { ok: true, value: expected };
}
