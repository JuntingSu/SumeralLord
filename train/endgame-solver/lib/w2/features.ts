// features.ts — W2 特征探针用的手工特征
//
// 只从局面结构计算，不跑 W2 判定器；用于 GBDT/线性探针，也可作为后续模型输入。
import { hexDistance, linkedCountOf, neighborsOf } from '@dl/shared';
import type { GameState } from '@dl/shared';
import type { RelaxedReach } from './negative.js';
import { relaxedAReach } from './negative.js';
import { adjacentPowerAt } from './points.js';
import { reachableEmptyCities } from './reach.js';
import {
  attackPowerOfSoldier,
  canActNow,
  canAttackNextTurn,
  emptyCities,
  enemyStrongholds,
  forceOf,
  geoOf,
  ownStrongholds,
} from './util.js';

function agg(xs: number[], prefix: string, out: Record<string, number>): void {
  if (xs.length === 0) {
    out[`${prefix}_min`] = 0;
    out[`${prefix}_mean`] = 0;
    out[`${prefix}_max`] = 0;
    out[`${prefix}_neg`] = 0;
    return;
  }
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  let neg = 0;
  for (const x of xs) {
    if (x < min) min = x;
    if (x > max) max = x;
    sum += x;
    if (x < 0) neg++;
  }
  out[`${prefix}_min`] = min;
  out[`${prefix}_mean`] = sum / xs.length;
  out[`${prefix}_max`] = max;
  out[`${prefix}_neg`] = neg;
}

export function extractW2Features(
  state: GameState,
  attackerSeat?: number,
  defenderSeat?: number,
): Record<string, number> {
  const seat = attackerSeat ?? state.currentSeat;
  const dSeat =
    defenderSeat ??
    state.forces.find((f) => f.exists && f.alive && f.seat !== seat)?.seat ??
    -1;
  const geo = geoOf(state);
  const aForce = forceOf(state, seat);
  const dForce = forceOf(state, dSeat);
  const out: Record<string, number> = {};

  const aPoints = aForce?.points ?? 0;
  const dPoints = dForce?.points ?? 0;
  const dIncome = linkedCountOf(state, dSeat);
  const dLinked = linkedCountOf(state, dSeat);
  const aLinked = linkedCountOf(state, seat);

  let aTotal = 0;
  let dTotal = 0;
  let aSoldiers = 0;
  let dSoldiers = 0;
  let aMovable = 0;
  let dMovable = 0;
  const aTiles: number[] = [];
  for (let i = 0; i < state.tiles.length; i++) {
    const s = state.tiles[i].soldier;
    if (!s) continue;
    if (s.owner === seat) {
      aTotal += s.strength;
      aSoldiers++;
      aTiles.push(i);
      if (canActNow(s)) aMovable++;
    } else if (s.owner === dSeat) {
      dTotal += s.strength;
      dSoldiers++;
      if (canActNow(s)) dMovable++;
    }
  }

  const dCities = enemyStrongholds(state, seat);
  const aCities = ownStrongholds(state, seat);
  const empties = emptyCities(state);
  const emptySet = new Set(empties);
  const dReachEmpty = reachableEmptyCities(state, dSeat, (t) => emptySet.has(t), {
    ignoreMovement: true,
  });

  // A 乐观 reach 一次算好
  const aReach: Array<{ from: number; reach: Map<number, RelaxedReach> }> = [];
  const aOcc = new Set<number>();
  for (const from of aTiles) {
    const reach = relaxedAReach(state, from);
    aReach.push({ from, reach });
    for (const t of reach.keys()) aOcc.add(t);
  }

  out.turn = state.turn;
  out.aPoints = aPoints;
  out.dPoints = dPoints;
  out.dIncome = dIncome;
  out.aLinked = aLinked;
  out.dLinked = dLinked;
  out.aSoldiers = aSoldiers;
  out.dSoldiers = dSoldiers;
  out.aMovable = aMovable;
  out.dMovable = dMovable;
  out.aTotalStrength = aTotal;
  out.dTotalStrength = dTotal;
  out.strengthRatio = aTotal / Math.max(1, dTotal);
  out.aStrongholds = aCities.length;
  out.dStrongholds = dCities.length;
  out.strongholdDiff = aCities.length - dCities.length;
  out.emptyCities = empties.length;
  out.dReachEmpty = dReachEmpty.size;
  out.aOccTiles = aOcc.size;

  // ---------- D 据点 ----------
  const dMarginsNext: number[] = [];
  const dMarginsNow: number[] = [];
  const dStrengths: number[] = [];
  const dAdjCounts: number[] = [];
  const dAdjLinked: number[] = [];
  const dDistances: number[] = [];
  let dKillableNow = 0;
  for (const c of dCities) {
    const s = state.tiles[c].soldier!;
    const strength = s.strength;
    dStrengths.push(strength);
    const adjNext = adjacentPowerAt(state, c, seat);
    let adjNow = 0;
    let adjCount = 0;
    let adjLinked = 0;
    for (const nb of neighborsOf(c, geo)) {
      const as = state.tiles[nb].soldier;
      if (!as || as.owner !== seat) continue;
      adjCount++;
      if (as.isLinked) adjLinked++;
      if (canActNow(as)) adjNow += attackPowerOfSoldier(as);
    }
    if (adjNow >= strength) dKillableNow++;
    dAdjCounts.push(adjCount);
    dAdjLinked.push(adjLinked);
    dMarginsNext.push(adjNext + aPoints - (strength + dPoints + dIncome));
    dMarginsNow.push(adjNow - strength);
    let bestDist = 99;
    for (const at of aTiles) {
      const d = hexDistance(at, c, geo);
      if (d < bestDist) bestDist = d;
    }
    dDistances.push(bestDist);
  }
  agg(dMarginsNext, 'dMarginNext', out);
  agg(dMarginsNow, 'dMarginNow', out);
  agg(dStrengths, 'dStrength', out);
  agg(dAdjCounts, 'dAdjCount', out);
  agg(dAdjLinked, 'dAdjLinked', out);
  agg(dDistances, 'dDist', out);
  out.dKillableNow = dKillableNow;

  // ---------- A 据点 ----------
  const aStrengths: number[] = [];
  const dCounterMargins: number[] = [];
  let aHomeVulnerable = 0;
  for (const a of aCities) {
    const s = state.tiles[a].soldier!;
    aStrengths.push(s.strength);
    const dp = adjacentPowerAt(state, a, dSeat);
    const margin = s.strength - dp;
    dCounterMargins.push(margin);
    if (margin <= 0) aHomeVulnerable++;
  }
  agg(aStrengths, 'aStrength', out);
  agg(dCounterMargins, 'dCounterMargin', out);
  out.aHomeVulnerable = aHomeVulnerable;

  // ---------- 空城 / D planter ----------
  const emptyCoverMargins: number[] = [];
  const emptyCoverNow: number[] = [];
  const emptyPlant: number[] = [];
  const emptyDistances: number[] = [];
  let emptyUncovered = 0;
  let emptyDPlanter = 0;
  for (const e of empties) {
    const coverNow = adjacentPowerAt(state, e, seat);
    emptyCoverNow.push(coverNow);
    if (coverNow <= 0) emptyUncovered++;
    let bestDist = 99;
    for (const at of aTiles) {
      const d = hexDistance(at, e, geo);
      if (d < bestDist) bestDist = d;
    }
    emptyDistances.push(bestDist);
  }
  for (const [e, rc] of dReachEmpty) {
    emptyDPlanter++;
    const cover = adjacentPowerAt(state, e, seat);
    emptyPlant.push(rc.strength);
    emptyCoverMargins.push(cover + aPoints - (rc.strength + dPoints + dIncome));
  }
  agg(emptyCoverMargins, 'emptyCoverMargin', out);
  agg(emptyCoverNow, 'emptyCoverNow', out);
  agg(emptyPlant, 'emptyPlant', out);
  agg(emptyDistances, 'emptyDist', out);
  out.emptyUncovered = emptyUncovered;
  out.emptyDPlanter = emptyDPlanter;

  // ---------- 距离场 ----------
  out.aToNearestD = dDistances.length ? Math.min(...dDistances) : 99;
  out.aToNearestEmpty = emptyDistances.length ? Math.min(...emptyDistances) : 99;

  return out;
}
