// score.ts — 局面简易打分（设计文档 §4）
//   1) 我方「每个」据点都必死 → −1
//      必死 = 该据点周围「有存活势力且非同队」的敌兵进攻力之和 > 据点兵兵力
//   2) 否则 → (我方总兵力 − 敌方总兵力) / (我方总兵力 + 敌方总兵力) ∈ [−1, 1]
// 视角：调用方传入参照方 seat（边的出发方）。
import { TERRAIN, neighborsOf } from '@dl/shared';
import type { BoardGeometry, GameState } from '@dl/shared';
import { opponentOf, perspectiveOf } from './identity.js';

function geoOf(state: GameState): BoardGeometry {
  return { rows: state.rows, columns: state.columns, cylindrical: state.cylindrical };
}

function sameTeamOf(state: GameState, a: number, b: number): boolean {
  if (a < 1 || a > 127 || b < 1 || b > 127) return false;
  const fa = state.forces.find((f) => f.seat === a);
  const fb = state.forces.find((f) => f.seat === b);
  return !!fa && !!fb && fa.team === fb.team;
}

/** 会行动的敌方：owner 属于存活势力且非同队（野生 0 / 阻挡 255 永不行动） */
function isActiveEnemy(state: GameState, seat: number, owner: number): boolean {
  if (owner < 1 || owner > 127) return false;
  if (sameTeamOf(state, seat, owner)) return false;
  const f = state.forces.find((x) => x.seat === owner);
  return !!f && f.exists && f.alive;
}

function attackPower(strength: number, isLinked: boolean): number {
  return isLinked ? strength - 1 : strength;
}

export function totalStrength(state: GameState, seat: number): number {
  let sum = 0;
  for (const t of state.tiles) if (t.soldier && t.soldier.owner === seat) sum += t.soldier.strength;
  return sum;
}

function enemyStrength(state: GameState, seat: number): number {
  let sum = 0;
  for (const t of state.tiles) {
    if (t.soldier && isActiveEnemy(state, seat, t.soldier.owner)) sum += t.soldier.strength;
  }
  return sum;
}

/** 该势力持有的据点格（据点地形且驻有本势力兵） */
function ownStrongholds(state: GameState, seat: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < state.tiles.length; i++) {
    const t = state.tiles[i];
    if (t.terrain !== TERRAIN.CITY) continue;
    if (!t.soldier || t.soldier.owner !== seat) continue;
    out.push(i);
  }
  return out;
}

/** 某据点当面的进攻力合计（只算会行动的敌兵） */
function inboundAttack(state: GameState, seat: number, tile: number, geo: BoardGeometry): number {
  let sum = 0;
  for (const nb of neighborsOf(tile, geo)) {
    const s = state.tiles[nb].soldier;
    if (!s || !isActiveEnemy(state, seat, s.owner)) continue;
    const p = attackPower(s.strength, s.isLinked);
    if (p > 0) sum += p;
  }
  return sum;
}

function strongholdDoomed(state: GameState, seat: number, tile: number, geo: BoardGeometry): boolean {
  const defender = state.tiles[tile].soldier;
  if (!defender) return true;
  return inboundAttack(state, seat, tile, geo) > defender.strength;
}

export function heuristicScore(state: GameState, seat: number): number {
  const geo = geoOf(state);
  const strongholds = ownStrongholds(state, seat);
  if (strongholds.every((t) => strongholdDoomed(state, seat, t, geo))) return -1;
  const mine = totalStrength(state, seat);
  const enemy = enemyStrength(state, seat);
  const m = mine + enemy;
  if (m === 0) return 0;
  return (mine - enemy) / m;
}

/**
 * 花掉 spend 点之后是否「所有据点仍然必死」。
 * 加点只能落在连兵上，救活一个据点需要 (进攻力 − 守军 + 1) 点，
 * 所以必死可以降到 (行动方案, 花费) 层判定，不必枚举加点的具体分配。
 */
export function doomedGivenSpend(state: GameState, seat: number, spend: number): boolean {
  const geo = geoOf(state);
  const strongholds = ownStrongholds(state, seat);
  if (strongholds.length === 0) return true;
  const deficits: number[] = [];
  for (const tile of strongholds) {
    const defender = state.tiles[tile].soldier!;
    const attack = inboundAttack(state, seat, tile, geo);
    if (attack <= defender.strength) return false; // 至少一个据点不危险 → 不是全必死
    if (defender.isLinked) deficits.push(attack - defender.strength + 1);
  }
  // 全部必死：只要能把任意一个连兵据点补到「进攻力 ≤ 守军」，就脱离全必死
  for (const d of deficits) if (d <= spend) return false;
  return true;
}

/**
 * 「花 S 点、并选择最有利的分配」时能达到的分数。
 * 总兵力只与花费 S 有关（加点不改变敌方兵力），只有必死与否才看分配。
 */
export function scoreWithSpend(state: GameState, seat: number, spend: number): number {
  if (doomedGivenSpend(state, seat, spend)) return -1;
  const mine = totalStrength(state, seat) + spend;
  const enemy = enemyStrength(state, seat);
  const m = mine + enemy;
  if (m === 0) return 0;
  return (mine - enemy) / m;
}

/**
 * 使 scoreWithSpend(s) > anchor 的最小花费 s（0…maxSpend）；无解返回 −1。
 * 分数对 s 单调不减（−1 → 兵力比，且兵力比随 s 递增），因此先闭式给下界再二分。
 */
export function minSpendAbove(state: GameState, seat: number, anchor: number, maxSpend: number): number {
  if (!Number.isFinite(anchor)) return 0; // −∞：任何花费都合格
  if (maxSpend < 0) return -1;
  const qualifies = (s: number): boolean => scoreWithSpend(state, seat, s) > anchor;
  if (!qualifies(maxSpend)) return -1;
  let lo = 0;
  const mine = totalStrength(state, seat);
  const enemy = enemyStrength(state, seat);
  if (anchor < 1 && mine + enemy > 0) {
    const guess = Math.floor((anchor * (mine + enemy) + enemy - mine) / (1 - anchor)) + 1;
    if (guess > 0) lo = Math.min(guess, maxSpend);
  }
  if (qualifies(lo)) return lo;
  let hi = maxSpend;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (qualifies(mid)) hi = mid;
    else lo = mid + 1;
  }
  return qualifies(lo) ? lo : -1;
}

export interface ScoreVerdict {
  decided: boolean;
  /** 胜方座席（decided 时非空） */
  winnerSeat: number | null;
}

/**
 * 任意时刻的代判：对「刚走完这回合的一方」打分，
 * score > high → 该方胜；score < low → 该方负（默认 0.7 / −0.3，非对称）。
 * 只用于非终局回合边界。该结论是启发式的，来源应记为 score 而非 terminal。
 */
export function decideByScore(state: GameState, high: number, low: number): ScoreVerdict {
  const mover = perspectiveOf(state);
  const s = heuristicScore(state, mover);
  if (s > high) return { decided: true, winnerSeat: mover };
  if (s < low) return { decided: true, winnerSeat: opponentOf(state, mover) };
  return { decided: false, winnerSeat: null };
}
