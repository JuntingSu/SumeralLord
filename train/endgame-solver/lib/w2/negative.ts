// negative.ts — W2 的快速负例筛（必要条件）
//
// 这里只做“违反 → 一定不是 W2”的 sound 检查；通过不代表 W2。
// 方向性：
//   - A 的上界要放宽：忽略 A 自家兵挡路、忽略接触/海洋失活、允许所有 A 点数都加到相关兵上；
//   - D 的反驳要可执行：D 的 planter 用真实可达（尊重占位/失活），D 的点数只用 carryover（保底）。
//
// 筛子：
//   1. 贴不到：D 据点本回合打不掉，且没有 A 兵能以正火力到达其邻格；
//   2. 空城盖不住：D 有一个“A 打不到、A 封不住路”的 planter 能把空城变成据点，
//      而 A 既占不住该空城，也没有足够覆盖火力（含 A 点数）杀掉 planter + D 保底加点；
//   3. 单城火力 + 点数上界：某 D 据点即使把 A 全部乐观火力 + A 全部点数算上，
//      仍 <= 守军 + D 保底点数；
//   6. 总资源：A 的总乐观火力 + A 点数 < 存活 D 据点守军之和 + D 保底点数。
import { isFullBreak, neighborsOf } from '@dl/shared';
import type { GameState } from '@dl/shared';
import { reachableTiles } from './reach.js';
import {
  attackPowerOfSoldier,
  canActNow,
  emptyCities,
  forceOf,
  geoOf,
  ownStrongholds,
} from './util.js';

export type NegativeFilter =
  | 'unreachable-stronghold'
  | 'uncoverable-empty-city'
  | 'firepower-points'
  | 'total-resources';

export interface NegativeReason {
  filter: NegativeFilter;
  detail: string;
}

export interface NegativeResult {
  notW2: boolean;
  mode: 'sound' | 'aggressive';
  attackerSeat: number;
  defenderSeat: number;
  reasons: NegativeReason[];
  stats: {
    elapsedMs: number;
    dStrongholds: number;
    survivingD: number;
    emptyCities: number;
    aReachTiles: number;
    dPlanters: number;
  };
}

export interface RelaxedReach {
  steps: number;
  powerUpper: number;
}

/** A 的乐观可达：只考虑地形/兵力上限，忽略士兵、接触失活、海洋失活 */
export function relaxedAReach(state: GameState, from: number): Map<number, RelaxedReach> {
  const out = new Map<number, RelaxedReach>();
  const s = state.tiles[from].soldier;
  if (!s || s.strength <= 0) return out;
  const geo = geoOf(state);
  const maxSteps = s.isLinked ? Math.max(0, s.strength - 1) : s.strength;
  out.set(from, { steps: 0, powerUpper: s.strength });
  if (maxSteps <= 0) return out;

  const queue: Array<{ tile: number; steps: number }> = [{ tile: from, steps: 0 }];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const nb of neighborsOf(cur.tile, geo)) {
      if (isFullBreak(state.tiles[nb].terrain)) continue;
      const steps = cur.steps + 1;
      if (steps > maxSteps) continue;
      const prev = out.get(nb);
      if (prev && prev.steps <= steps) continue;
      const powerUpper = Math.max(1, s.strength - steps);
      out.set(nb, { steps, powerUpper });
      queue.push({ tile: nb, steps });
    }
  }
  return out;
}

function maxPowerFromMapOnNeighbors(
  state: GameState,
  city: number,
  reach: Map<number, RelaxedReach>,
): number {
  const geo = geoOf(state);
  let best = 0;
  for (const nb of neighborsOf(city, geo)) {
    const r = reach.get(nb);
    if (r && r.powerUpper > best) best = r.powerUpper;
  }
  return best;
}

export function quickNotW2(
  state: GameState,
  attackerSeat?: number,
  defenderSeat?: number,
  opts: { mode?: 'sound' | 'aggressive' } = {},
): NegativeResult {
  const started = Date.now();
  const mode = opts.mode ?? 'sound';
  const seat = attackerSeat ?? state.currentSeat;
  const dSeat =
    defenderSeat ??
    state.forces.find((f) => f.exists && f.alive && f.seat !== seat)?.seat ??
    -1;
  const emptyResult = (reasons: NegativeReason[] = []): NegativeResult => ({
    notW2: reasons.length > 0,
    mode,
    attackerSeat: seat,
    defenderSeat: dSeat,
    reasons,
    stats: {
      elapsedMs: Date.now() - started,
      dStrongholds: 0,
      survivingD: 0,
      emptyCities: 0,
      aReachTiles: 0,
      dPlanters: 0,
    },
  });

  const aForce = forceOf(state, seat);
  const dForce = forceOf(state, dSeat);
  if (!aForce || !aForce.alive || !dForce || !dForce.alive || state.finished) {
    return emptyResult();
  }

  const geo = geoOf(state);
  const dCities = ownStrongholds(state, dSeat);
  if (dCities.length === 0) return emptyResult();

  // A 兵乐观 reach（一次算好）
  const aReachMaps: Array<{ from: number; reach: Map<number, RelaxedReach> }> = [];
  const aOccSet = new Set<number>();
  for (let i = 0; i < state.tiles.length; i++) {
    const s = state.tiles[i].soldier;
    if (!s || s.owner !== seat) continue;
    const reach = relaxedAReach(state, i);
    aReachMaps.push({ from: i, reach });
    for (const t of reach.keys()) aOccSet.add(t);
  }

  // A 本回合能杀掉的 D 据点（乐观：互斥忽略）
  const killNow = new Set<number>();
  for (const c of dCities) {
    const strength = state.tiles[c].soldier!.strength;
    let power = 0;
    for (const nb of neighborsOf(c, geo)) {
      const s = state.tiles[nb].soldier;
      if (!s || s.owner !== seat || !canActNow(s)) continue;
      const p = attackPowerOfSoldier(s);
      if (p > 0) power += p;
    }
    if (power >= strength) killNow.add(c);
  }
  const survivingD = dCities.filter((c) => !killNow.has(c));
  // 乐观地假设 A 能把所有“当前可杀”的 D 据点都杀掉：若一个不剩，这是 W1 子集，
  // 不能判非 W2（否则会误杀真正的正例）。
  if (survivingD.length === 0) return emptyResult();

  const aPoints = aForce.points ?? 0;
  const dCarryover = dForce.points ?? 0;

  const sumMaxPowerToCity = (city: number): number => {
    let sum = 0;
    for (const { reach } of aReachMaps) sum += maxPowerFromMapOnNeighbors(state, city, reach);
    return sum;
  };

  const aCanAttackTile = (target: number): boolean => {
    for (const { reach } of aReachMaps) {
      if (maxPowerFromMapOnNeighbors(state, target, reach) > 0) return true;
    }
    return false;
  };

  // ---------- 筛 1：贴不到 ----------
  const reasons: NegativeReason[] = [];
  for (const c of survivingD) {
    const maxPower = sumMaxPowerToCity(c);
    if (maxPower <= 0) {
      reasons.push({
        filter: 'unreachable-stronghold',
        detail: `D 据点 ${c}（守军 ${state.tiles[c].soldier!.strength}）本回合打不掉，且没有 A 兵能到达其邻格`,
      });
    }
  }

  // ---------- 筛 2：空城盖不住 ----------
  const emptySet = new Set(emptyCities(state));
  // D 的 planter：真实可达（尊重占位/失活），但按“下回合有移动力”计算
  const planterMap = new Map<number, Array<{ from: number; strength: number; unblocked: boolean }>>();
  let planterCount = 0;
  for (let from = 0; from < state.tiles.length; from++) {
    const s = state.tiles[from].soldier;
    if (!s || s.owner !== dSeat) continue;
    if (s.isLinked && s.strength <= 1) continue;
    const actual = reachableTiles(state, from, 5000, { ignoreMovement: true });
    if (actual.size <= 1) continue;
    let unblocked: Map<number, unknown> | null = null;
    if (mode === 'sound') {
      unblocked = reachableTiles(state, from, 5000, {
        ignoreMovement: true,
        forbiddenTiles: aOccSet,
      });
    }
    for (const [tile, r] of actual) {
      if (tile === from || !emptySet.has(tile)) continue;
      planterCount++;
      const arr = planterMap.get(tile) ?? [];
      arr.push({
        from,
        strength: r.strength,
        unblocked: mode === 'aggressive' ? true : !!unblocked?.has(tile),
      });
      planterMap.set(tile, arr);
    }
  }

  for (const [e, planters] of planterMap) {
    if (aOccSet.has(e)) continue; // A 能占住该空城，deny b
    // 只保留 A 打不到、且路径 A 封不住的 planter
    const usable = planters.filter((p) => !aCanAttackTile(p.from) && p.unblocked);
    if (usable.length === 0) continue;
    const plantMax = Math.max(...usable.map((p) => p.strength));
    let coverMax = 0;
    for (const { reach } of aReachMaps) coverMax += maxPowerFromMapOnNeighbors(state, e, reach);
    coverMax += aPoints;
    if (coverMax >= plantMax + dCarryover) continue; // A 覆盖火力够（乐观）
    reasons.push({
      filter: 'uncoverable-empty-city',
      detail:
        `D 可从 ${usable.map((p) => p.from).join(',')} 造点空城 ${e}（最强 ${plantMax}），` +
        `A 覆盖火力上界 ${coverMax} < ${plantMax} + D保底点 ${dCarryover}`,
    });
  }

  // ---------- 筛 3：单城火力 + 点数上界 ----------
  for (const c of survivingD) {
    const strength = state.tiles[c].soldier!.strength;
    const maxPower = sumMaxPowerToCity(c) + aPoints;
    const need = Math.max(0, maxPower + 1 - strength);
    if (need <= dCarryover) {
      reasons.push({
        filter: 'firepower-points',
        detail:
          `D 据点 ${c} 守军 ${strength}；A 乐观火力+点数 ${maxPower}，` +
          `D 只需加 ${need} 点（保底 ${dCarryover}）即可不可杀`,
      });
    }
  }

  // ---------- 筛 6：总资源 ----------
  if (survivingD.length > 0) {
    let aTotal = aPoints;
    for (const { reach } of aReachMaps) {
      let best = 0;
      for (const c of survivingD) {
        const p = maxPowerFromMapOnNeighbors(state, c, reach);
        if (p > best) best = p;
      }
      aTotal += best;
    }
    let dTotal = dCarryover;
    for (const c of survivingD) dTotal += state.tiles[c].soldier!.strength;
    if (aTotal < dTotal) {
      reasons.push({
        filter: 'total-resources',
        detail: `A 总乐观火力+点数 ${aTotal} < 存活 D 据点数 + D保底点 ${dTotal}`,
      });
    }
  }

  const result = emptyResult(reasons);
  result.stats.dStrongholds = dCities.length;
  result.stats.survivingD = survivingD.length;
  result.stats.emptyCities = emptySet.size;
  result.stats.aReachTiles = aOccSet.size;
  result.stats.dPlanters = planterCount;
  return result;
}
