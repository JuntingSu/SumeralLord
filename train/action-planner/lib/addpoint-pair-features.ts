// 第二轮候选对特征：训练（Python）与推理（TS）共用同一口径。
import { isStrongholdTerrain, TERRAIN } from '@dl/shared';
import type { GameState } from '@dl/shared';
import type { TargetInfo } from './addpoint.js';
import type { PairCandidate } from './addpoint-pair.js';

function sameTeam(state: GameState, a: number, b: number): boolean {
  if (a === b) return true;
  const fa = state.forces.find((force) => force.seat === a);
  const fb = state.forces.find((force) => force.seat === b);
  return !!fa && !!fb && fa.team === fb.team;
}

export const PAIR_FEATURE_DIM = 23;

export function pairFeatures(
  state: GameState,
  seat: number,
  soldierInfo: TargetInfo,
  pair: PairCandidate,
): number[] {
  const target = state.tiles[pair.targetTile];
  const soldier = target.soldier;
  const enemy = soldier && !sameTeam(state, seat, soldier.owner) ? soldier : null;
  const terrain = target.terrain;
  return [
    Math.min(1, pair.x / 32),
    Math.min(1, pair.base / 32),
    pair.maxExtra / 4,
    Math.max(-1, Math.min(1, (pair.x - pair.strength) / 32)),
    terrain === TERRAIN.PLAIN ? 1 : 0,
    terrain === TERRAIN.CITY ? 1 : 0,
    terrain === TERRAIN.OCEAN ? 1 : 0,
    terrain !== TERRAIN.PLAIN && terrain !== TERRAIN.CITY && terrain !== TERRAIN.OCEAN ? 1 : 0,
    isStrongholdTerrain(terrain) ? 1 : 0,
    enemy ? 1 : 0,
    enemy ? Math.min(1, enemy.strength / 100) : 0,
    enemy?.isLinked ? 1 : 0,
    enemy && enemy.counter > 0 ? 1 : 0,
    soldier ? 0 : 1,
    Math.min(1, soldierInfo.strength / 100),
    Math.min(1, soldierInfo.defenseDeficit / 100),
    Math.min(1, soldierInfo.attackThreshold / 100),
    Math.min(1, soldierInfo.nearestHostile / 20),
    soldierInfo.frontline ? 1 : 0,
    soldierInfo.openness ? 1 : 0,
    soldierInfo.isStronghold ? 1 : 0,
    isStrongholdTerrain(terrain) && enemy?.isLinked ? 1 : 0,
    0, // is_skip：普通候选对为 0；每兵额外追加一个 skip 候选，最后一维为 1
  ].map((value) => Math.round(value * 1000) / 1000);
}
