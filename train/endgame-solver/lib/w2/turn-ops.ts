// turn-ops.ts — 把候选动作序列落到真实 reducer 上
import { applyIntent } from '@dl/shared';
import type { GameState, PlayerIntent } from '@dl/shared';
import type { PointAlloc } from './types.js';

export function applyIntentOk(state: GameState, seat: number, intent: PlayerIntent): GameState | null {
  const r = applyIntent(state, { actor: { kind: 'PLAYER', seat }, intent });
  return r.ok ? r.state : null;
}

/** 沿路径逐步 MOVE；任一步失败返回 null */
export function applyPath(state: GameState, seat: number, path: number[]): GameState | null {
  let cur: GameState = state;
  for (let i = 1; i < path.length; i++) {
    const next = applyIntentOk(cur, seat, { intentType: 'MOVE', from: path[i - 1]!, to: path[i]! });
    if (!next) return null;
    cur = next;
  }
  return cur;
}

export function applyAttack(state: GameState, seat: number, from: number, to: number): GameState | null {
  return applyIntentOk(state, seat, { intentType: 'ATTACK', from, to });
}

/** 若还在 ACTION，先切到 ADD_POINT */
export function ensureAddPoint(state: GameState, seat: number): GameState | null {
  if (state.phase === 'ADD_POINT') return state;
  if (state.phase !== 'ACTION') return null;
  return applyIntentOk(state, seat, { intentType: 'SWITCH_PHASE' });
}

/**
 * 应用加点。amount 会按 reducer 的规则扣点；点数归 0 时 reducer 会自动结束回合。
 * 返回 null 表示失败。
 */
export function applyPoints(state: GameState, seat: number, allocs: PointAlloc[]): GameState | null {
  const start = ensureAddPoint(state, seat);
  if (!start) return null;
  let cur: GameState = start;
  for (const a of allocs) {
    if (a.amount <= 0) continue;
    if (cur.currentSeat !== seat) break; // 已自动结束回合
    if (cur.phase !== 'ADD_POINT') {
      // 点数已耗尽后 reducer 可能已结束；不应再有剩余分配
      break;
    }
    const next = applyIntentOk(cur, seat, { intentType: 'ADD_POINT', coordinate: a.tile, amount: a.amount });
    if (!next) return null;
    cur = next;
  }
  return cur;
}

/** 结束当前势力的 ACTION/ADD_POINT，进入下一势力 */
export function finishTurn(state: GameState, seat: number): GameState | null {
  let cur: GameState = state;
  for (let guard = 0; guard < 4; guard++) {
    if (cur.currentSeat !== seat) return cur;
    if (cur.phase !== 'ACTION' && cur.phase !== 'ADD_POINT') return cur;
    const next = applyIntentOk(cur, seat, { intentType: 'SWITCH_PHASE' });
    if (!next) return null;
    cur = next;
  }
  return cur.currentSeat === seat ? null : cur;
}

/** 应用一段 ACTION 意图序列（MOVE/ATTACK/SWITCH_PHASE） */
export function applyActionIntents(state: GameState, seat: number, intents: PlayerIntent[]): GameState | null {
  let cur: GameState = state;
  for (const intent of intents) {
    if (cur.currentSeat !== seat) break;
    if (intent.intentType === 'SWITCH_PHASE' && cur.phase !== 'ACTION') break;
    const next = applyIntentOk(cur, seat, intent);
    if (!next) return null;
    cur = next;
    if (cur.phase === 'ADD_POINT' || cur.currentSeat !== seat) break;
  }
  return cur;
}
