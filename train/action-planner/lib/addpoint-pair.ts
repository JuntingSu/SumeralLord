// ADD_POINT 第二轮：连兵 → 目标地块 的候选对与 x 计算。
//
// x(s,t) = 从连兵 s 出发，进入目标 t 的最短路径成本；进入一格的成本 =
//   (该格敌兵兵力，若是我方/同队兵则 0) + 1
// 起始格不计成本；全断地形不可进入。按用户确认的口径，同队占格按 1 通行。
//
// 候选对 eligibility：x > a - 4（即 a < x + 4），基础需求 base = max(0, x - a)，
// 额外 extra ∈ [0, 4]（且 a + base + extra <= x + 4）。
import { applyIntent, isFullBreak, isStrongholdTerrain, neighborsOf } from '@dl/shared';
import type { BoardGeometry, GameState, PlayerIntent } from '@dl/shared';
import { buildAddPointContext, type TargetInfo } from './addpoint.js';

export interface PairCandidate {
  soldierTile: number;
  targetTile: number;
  /** 到达目标的路径成本 */
  x: number;
  /** 连兵当前兵力（第一轮之后） */
  strength: number;
  /** 补到 x 需要的点数 */
  base: number;
  /** 在 base 之上可选 0..maxExtra */
  maxExtra: number;
}

export type PruneReason = 'no_target' | 'over_funded' | 'over_budget' | 'capped';

export interface PairPhaseResult {
  points: number;
  soldiers: number[];
  keptSoldiers: number[];
  pairs: PairCandidate[];
  perSoldier: Map<number, PairCandidate[]>;
  prune: Record<PruneReason, number>;
}

export type TargetMode = 'all' | 'strategic';

export interface PairOptions {
  /** 第二轮可用点数；缺省为当前 force.points */
  remaining?: number;
  /** 每兵最多保留多少个目标（按 x 升序），缺省 24 */
  maxTargetsPerSoldier?: number;
  /**
   * 目标集合口径：
   *  - all：所有非己方且可进入地块（用户最初口径，候选极多）
   *  - strategic：敌兵 + 空据点（推荐剪枝；空平原不作为加点目标）
   */
  targetMode?: TargetMode;
}

function sameTeam(state: GameState, a: number, b: number): boolean {
  if (a === b) return true;
  const fa = state.forces.find((force) => force.seat === a);
  const fb = state.forces.find((force) => force.seat === b);
  return !!fa && !!fb && fa.team === fb.team;
}

function enterCost(state: GameState, seat: number, tile: number): number | null {
  if (isFullBreak(state.tiles[tile].terrain)) return null;
  const soldier = state.tiles[tile].soldier;
  if (soldier && sameTeam(state, seat, soldier.owner)) return 1;
  if (soldier) return soldier.strength + 1;
  return 1;
}

function isTargetTile(state: GameState, seat: number, tile: number, mode: TargetMode): boolean {
  const soldier = state.tiles[tile].soldier;
  if (soldier) return !sameTeam(state, seat, soldier.owner);
  return mode === 'all' || isStrongholdTerrain(state.tiles[tile].terrain);
}

/** 单源、按整数距离分桶的 Dijkstra（Dial）。只扩展到 maxCost。 */
function boundedDistances(
  state: GameState,
  seat: number,
  start: number,
  maxCost: number,
  neighbors: number[][],
): Int32Array {
  const n = state.tiles.length;
  const dist = new Int32Array(n).fill(-1);
  const buckets: number[][] = Array.from({ length: maxCost + 1 }, () => []);
  dist[start] = 0;
  buckets[0].push(start);
  for (let d = 0; d <= maxCost; d++) {
    const bucket = buckets[d];
    for (let i = 0; i < bucket.length; i++) {
      const u = bucket[i];
      if (dist[u] !== d) continue;
      for (const v of neighbors[u]) {
        const cost = enterCost(state, seat, v);
        if (cost === null) continue;
        const nd = d + cost;
        if (nd > maxCost) continue;
        if (dist[v] === -1 || nd < dist[v]) {
          dist[v] = nd;
          buckets[nd].push(v);
        }
      }
    }
  }
  return dist;
}

/**
 * 计算一个 ADD_POINT 局面的第二轮候选对。
 * state 应是第一轮（防守缺口）已经执行后的局面。
 */
export function computePairCandidates(
  state: GameState,
  seat: number,
  options: PairOptions = {},
): PairPhaseResult {
  const force = state.forces.find((item) => item.seat === seat);
  const points = options.remaining ?? force?.points ?? 0;
  const cap = options.maxTargetsPerSoldier ?? 24;
  const targetMode = options.targetMode ?? 'all';
  const soldiers: number[] = [];
  for (let i = 0; i < state.tiles.length; i++) {
    const soldier = state.tiles[i].soldier;
    if (soldier && soldier.owner === seat && soldier.isLinked) soldiers.push(i);
  }
  const neighbors = Array.from({ length: state.tiles.length }, (_, i) =>
    neighborsOf(i, { rows: state.rows, columns: state.columns, cylindrical: state.cylindrical } as BoardGeometry),
  );
  const perSoldier = new Map<number, PairCandidate[]>();
  const prune: Record<PruneReason, number> = { no_target: 0, over_funded: 0, over_budget: 0, capped: 0 };
  const keptSoldiers: number[] = [];
  const all: PairCandidate[] = [];
  if (points <= 0 || soldiers.length === 0) {
    return { points, soldiers, keptSoldiers, pairs: all, perSoldier, prune };
  }

  for (const tile of soldiers) {
    const soldier = state.tiles[tile].soldier!;
    const a = soldier.strength;
    const maxCost = a + Math.max(0, points);
    const dist = boundedDistances(state, seat, tile, maxCost, neighbors);
    const candidates: PairCandidate[] = [];
    let reachableTargets = 0;
    let overFunded = 0;
    for (let target = 0; target < state.tiles.length; target++) {
      if (target === tile || dist[target] < 0 || !isTargetTile(state, seat, target, targetMode)) continue;
      reachableTargets++;
      const x = dist[target];
      // eligibility: x > a - 4；整数等价 x >= a - 3
      if (x < a - 3) {
        overFunded++;
        continue;
      }
      const base = Math.max(0, x - a);
      if (base > points) continue;
      const maxExtra = Math.min(4, x + 4 - a);
      if (maxExtra < 1) continue;
      candidates.push({ soldierTile: tile, targetTile: target, x, strength: a, base, maxExtra });
    }
    if (reachableTargets === 0) {
      prune.no_target++;
      continue;
    }
    if (candidates.length === 0) {
      if (overFunded === reachableTargets) prune.over_funded++;
      else prune.over_budget++;
      continue;
    }
    candidates.sort((p, q) => p.x - q.x || p.targetTile - q.targetTile);
    if (candidates.length > cap) {
      prune.capped += candidates.length - cap;
      candidates.length = cap;
    }
    keptSoldiers.push(tile);
    perSoldier.set(tile, candidates);
    all.push(...candidates);
  }

  return { points, soldiers, keptSoldiers, pairs: all, perSoldier, prune };
}

/** 只补防守缺口的第一轮分配（不补进攻阈值、不做 fill）。 */
export function defenseOnlyAllocation(state: GameState, seat: number): Map<number, number> {
  const ctx = buildAddPointContext(state, seat);
  const out = new Map<number, number>();
  let remaining = ctx.points;
  if (remaining <= 0) return out;
  const infos = [...ctx.targetInfo].sort(
    (a, b) => b.defenseDeficit - a.defenseDeficit || b.strength - a.strength,
  );
  for (const info of infos) {
    if (remaining <= 0) break;
    const give = Math.min(Math.max(0, info.defenseDeficit), remaining);
    if (give > 0) {
      out.set(info.tile, give);
      remaining -= give;
    }
  }
  return out;
}

/** 把分配表按 tile 升序应用为 ADD_POINT（不加 SWITCH）。 */
export function applyAllocationIntents(
  state: GameState,
  seat: number,
  allocation: ReadonlyMap<number, number>,
): GameState {
  let current = state;
  const tiles = [...allocation.keys()].sort((a, b) => a - b);
  for (const tile of tiles) {
    const amount = allocation.get(tile) ?? 0;
    if (amount <= 0) continue;
    if (current.finished || current.currentSeat !== seat || current.phase !== 'ADD_POINT') break;
    const result = applyIntent(current, {
      actor: { kind: 'PLAYER', seat },
      intent: { intentType: 'ADD_POINT', coordinate: tile, amount } as PlayerIntent,
    });
    if (!result.ok) break;
    current = result.state;
  }
  return current;
}

/** 目标特征的便捷索引（供标签/分析用）。 */
export function targetInfoOf(state: GameState, seat: number, tile: number): TargetInfo | undefined {
  return buildAddPointContext(state, seat).targetInfo.find((info) => info.tile === tile);
}
