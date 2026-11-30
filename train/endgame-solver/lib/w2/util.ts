// util.ts — W2 判定共用的小工具
import {
  TERRAIN,
  TERRAIN_PROPS,
  applyIntent,
  isStrongholdTerrain,
  neighborsOf,
} from '@dl/shared';
import type { BoardGeometry, GameState, PlayerIntent } from '@dl/shared';

export function geoOf(state: GameState): BoardGeometry {
  return { rows: state.rows, columns: state.columns, cylindrical: state.cylindrical };
}

export function forceOf(state: GameState, seat: number) {
  return state.forces.find((f) => f.seat === seat);
}

export function sameTeamOf(state: GameState, a: number, b: number): boolean {
  if (a < 1 || a > 127 || b < 1 || b > 127) return false;
  const fa = forceOf(state, a);
  const fb = forceOf(state, b);
  return !!fa && !!fb && fa.team === fb.team;
}

export function attackPowerOfSoldier(s: { strength: number; isLinked: boolean }): number {
  return s.isLinked ? s.strength - 1 : s.strength;
}

export function canAttackNextTurn(s: { strength: number; isLinked: boolean }): boolean {
  // 下回合 PREPARE 会刷新移动力，只排除兵力 1 连兵（power 0）
  return attackPowerOfSoldier(s) > 0;
}

/** 本回合可行动（用于 A/D 的 ACTION 枚举） */
export function canActNow(s: { strength: number; isLinked: boolean; hasMovement: boolean }): boolean {
  if (!s.hasMovement) return false;
  if (s.isLinked && s.strength <= 1) return false;
  return attackPowerOfSoldier(s) > 0;
}

export function enemyStrongholds(state: GameState, attackerSeat: number): number[] {
  const attacker = forceOf(state, attackerSeat);
  if (!attacker) return [];
  const out: number[] = [];
  for (let i = 0; i < state.tiles.length; i++) {
    const t = state.tiles[i];
    const s = t.soldier;
    if (!s || !isStrongholdTerrain(t.terrain)) continue;
    const f = forceOf(state, s.owner);
    if (!f || !f.exists || !f.alive || f.team === attacker.team) continue;
    out.push(i);
  }
  return out;
}

export function ownStrongholds(state: GameState, seat: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < state.tiles.length; i++) {
    const t = state.tiles[i];
    if (t.soldier && t.soldier.owner === seat && isStrongholdTerrain(t.terrain)) out.push(i);
  }
  return out;
}

export function emptyCities(state: GameState): number[] {
  const out: number[] = [];
  for (let i = 0; i < state.tiles.length; i++) {
    const t = state.tiles[i];
    if (t.terrain === TERRAIN.CITY && !t.soldier) out.push(i);
  }
  return out;
}

/** 目标格相邻是否有“非同队 CITY 上的兵”（接触失活触发） */
export function hasContactInactiveSource(state: GameState, tile: number, owner: number, geo: BoardGeometry): boolean {
  for (const nb of neighborsOf(tile, geo)) {
    const t = state.tiles[nb];
    if (!isStrongholdTerrain(t.terrain)) continue;
    const s = t.soldier;
    if (!s) continue;
    if (!sameTeamOf(state, owner, s.owner)) return true;
  }
  return false;
}

export function isOceanEntryInactive(state: GameState, from: number, to: number): boolean {
  const props = TERRAIN_PROPS[state.tiles[to].terrain];
  return !!props?.oceanEnterInactive && state.tiles[from].terrain === TERRAIN.OCEAN;
}

export function applyOne(state: GameState, seat: number, intent: PlayerIntent): GameState | null {
  const r = applyIntent(state, { actor: { kind: 'PLAYER', seat }, intent });
  return r.ok ? r.state : null;
}

/** 直接改兵力（只用于 W1 评估的拷贝，不走 reducer） */
export function withStrongholdsBoosted(state: GameState, allocs: Array<{ tile: number; amount: number }>): GameState {
  if (allocs.length === 0) return state;
  const byTile = new Map<number, number>();
  for (const a of allocs) byTile.set(a.tile, (byTile.get(a.tile) ?? 0) + a.amount);
  return {
    ...state,
    tiles: state.tiles.map((t, i) => {
      const add = byTile.get(i);
      if (!add || !t.soldier) return t;
      return { terrain: t.terrain, soldier: { ...t.soldier, strength: t.soldier.strength + add } };
    }),
  };
}

/** 状态摘要（用于 JSON/日志） */
export function summarizeStrongholds(state: GameState, seat: number): Array<{ tile: number; strength: number }> {
  return ownStrongholds(state, seat).map((tile) => ({
    tile,
    strength: state.tiles[tile]!.soldier!.strength,
  }));
}

/** 轻量状态键：只覆盖 W2 相关要素，用于候选/计划去重 */
export function w2ProfileKey(state: GameState): string {
  const parts: string[] = [`${state.currentSeat}|${state.phase}|${state.finished ? 1 : 0}`];
  for (let i = 0; i < state.tiles.length; i++) {
    const s = state.tiles[i].soldier;
    if (!s) continue;
    parts.push(`${i}:${s.owner},${s.strength},${s.isLinked ? 1 : 0},${s.hasMovement ? 1 : 0}`);
  }
  for (const f of state.forces) {
    if (f.exists) parts.push(`f${f.seat}:${f.alive ? 1 : 0},${f.points}`);
  }
  return parts.join(';');
}
