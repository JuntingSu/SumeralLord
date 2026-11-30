// points.ts — W2 中的加点求解
//
// 时序：
//   - A 的点在 ACTION 后分配，只影响“A 下回合 W1 火力”和“D 反杀难度”；
//   - D 的点在 ACTION 后分配，只影响“A 下回合 W1 门槛”。
//
// 这里做两件事：
//   1. D 的点数反驳：是否存在分配使 A 的 W1 不成立；
//   2. A 的点数启发式分配：优先保证 D 反杀不成立，再补足 W1 缺口。
import { linkedCountOf, neighborsOf } from '@dl/shared';
import type { GameState } from '@dl/shared';
import { w1Check } from '../w1.js';
import type { PointAlloc } from './types.js';
import type { GameState as GS } from '@dl/shared';
import {
  attackPowerOfSoldier,
  canAttackNextTurn,
  emptyCities,
  enemyStrongholds,
  forceOf,
  geoOf,
  ownStrongholds,
  withStrongholdsBoosted,
} from './util.js';
import { reachableEmptyCities } from './reach.js';

/** 在“A 的回合开始”语义下判定 W1；与当前 currentSeat/phase 无关 */
function w1ForSeatAtTurnStart(state: GS, seat: number) {
  if (state.finished) return { w1: false as const };
  const clone: GS = { ...state, currentSeat: seat, phase: 'ACTION' as const, finished: false };
  return w1Check(clone, seat, { turnStart: true });
}

function w1ForAAtTurnStart(state: GS, attackerSeat: number) {
  return w1ForSeatAtTurnStart(state, attackerSeat);
}

export interface PointRefutationResult {
  alloc: PointAlloc[] | null;
  /** false 表示枚举被 cap，未证明不存在 */
  complete: boolean;
  nodes: number;
}

/** 某据点周围所有“下回合能进攻”的兵的火力之和（不考虑互斥分配，作为上界） */
export function adjacentPowerAt(state: GameState, cityTile: number, seat: number): number {
  const geo = geoOf(state);
  let sum = 0;
  for (const nb of neighborsOf(cityTile, geo)) {
    const s = state.tiles[nb].soldier;
    if (!s || s.owner !== seat || !canAttackNextTurn(s)) continue;
    sum += attackPowerOfSoldier(s);
  }
  return sum;
}

function aggregate(allocs: PointAlloc[]): PointAlloc[] {
  const m = new Map<number, number>();
  for (const a of allocs) m.set(a.tile, (m.get(a.tile) ?? 0) + a.amount);
  return [...m.entries()].filter(([, n]) => n > 0).map(([tile, amount]) => ({ tile, amount }));
}

/**
 * D 的点数反驳。
 *
 * 先做单城速判：把某据点加到“超过周围所有 A 火力”即可让 W1 失败（A 必须清掉全部据点）。
 * 若单城不够，再枚举小规模分配（cap 内），覆盖“分配点破坏 A 的不相交分配”的情形。
 */
export function findDPointRefutation(
  state: GameState,
  attackerSeat: number,
  defenderSeat: number,
  cap = 2000,
): PointRefutationResult {
  const dForce = forceOf(state, defenderSeat);
  const points = dForce?.points ?? 0;
  const strongholds = ownStrongholds(state, defenderSeat);

  if (strongholds.length === 0) return { alloc: null, complete: true, nodes: 0 };
  if (points <= 0) {
    const w1 = w1ForAAtTurnStart(state, attackerSeat);
    return { alloc: w1.w1 ? null : [], complete: true, nodes: 0 };
  }

  // 单城速判
  const needs = strongholds.map((tile) => {
    const strength = state.tiles[tile]!.soldier!.strength;
    const power = adjacentPowerAt(state, tile, attackerSeat);
    return { tile, strength, need: Math.max(0, power + 1 - strength) };
  });
  for (const n of needs) {
    if (n.need <= points) {
      const alloc = [{ tile: n.tile, amount: n.need }];
      const boosted = withStrongholdsBoosted(state, alloc);
      if (!w1ForAAtTurnStart(boosted, attackerSeat).w1) {
        return { alloc, complete: true, nodes: 0 };
      }
    }
  }

  // 小规模枚举：每个据点最多加到 need（再多对“单城不可杀”无意义，但可能影响分配）
  const caps = needs.map((n) => Math.min(n.need, points));
  let nodes = 0;
  let capped = false;
  const chosen: PointAlloc[] = [];

  const dfs = (i: number, remaining: number): PointAlloc[] | null => {
    if (i === strongholds.length) {
      const alloc = aggregate(chosen);
      const boosted = withStrongholdsBoosted(state, alloc);
      return w1ForAAtTurnStart(boosted, attackerSeat).w1 ? null : alloc;
    }
    const tile = strongholds[i]!;
    const capI = Math.min(caps[i]!, remaining);
    for (let amount = capI; amount >= 0; amount--) {
      if (++nodes > cap) {
        capped = true;
        return null;
      }
      if (amount > 0) chosen.push({ tile, amount });
      const hit = dfs(i + 1, remaining - amount);
      if (amount > 0) chosen.pop();
      if (hit) return hit;
      if (capped) return null;
    }
    return null;
  };

  const hit = dfs(0, points);
  return { alloc: hit, complete: !capped, nodes };
}

export type APointMode = 'defense-first' | 'offense-first' | 'balanced';

/**
 * A 的启发式加点：
 *   - defense：D 的 d 是静态 W1；给 A 据点加点，使其打不动；
 *   - offense：给 D 据点旁的 A 连兵加点，补足下回合 W1 缺口。
 */
export function allocateAPoints(
  state: GameState,
  attackerSeat: number,
  defenderSeat: number,
  mode: APointMode = 'balanced',
): PointAlloc[] {
  const aForce = forceOf(state, attackerSeat);
  let remaining = aForce?.points ?? 0;
  if (remaining <= 0) return [];

  const allocs: PointAlloc[] = [];
  const add = (tile: number, amount = 1) => {
    if (amount <= 0 || remaining <= 0) return;
    const n = Math.min(amount, remaining);
    allocs.push({ tile, amount: n });
    remaining -= n;
  };

  const aCities = ownStrongholds(state, attackerSeat);
  const dCities = enemyStrongholds(state, attackerSeat);
  const geo = geoOf(state);

  // 防御缺口：只有 D 当前真的能反杀（静态 W1）时，才值得把 A 的点投到守据点上；
  // 只防住一个据点但 D 清不掉全部据点，不能阻止 D 的 d。
  const defenseDeficit = new Map<number, number>();
  if (w1ForSeatAtTurnStart(state, defenderSeat).w1) {
    for (const t of aCities) {
      const dPower = adjacentPowerAt(state, t, defenderSeat);
      const s = state.tiles[t]!.soldier!.strength;
      defenseDeficit.set(t, Math.max(0, dPower + 1 - s));
    }
  }

  // D 下回合的点数收入 ≈ 当前连兵数（A 的攻击可能削减，这里保守估计）
  const dPoints = linkedCountOf(state, defenderSeat);

  // 进攻缺口：D 据点兵力 + D 可能的加点 - A 贴脸火力
  const offenseDeficit = new Map<number, number>();
  for (const t of dCities) {
    const aPower = adjacentPowerAt(state, t, attackerSeat);
    const s = state.tiles[t]!.soldier!.strength;
    offenseDeficit.set(t, Math.max(0, s + dPoints - aPower));
  }

  // 覆盖缺口：D 可达空城上“最强 plant + D 点数” - A 覆盖火力
  const coverDeficit = new Map<number, number>();
  {
    const emptySet = new Set(emptyCities(state));
    const reach = reachableEmptyCities(state, defenderSeat, (t) => emptySet.has(t), { ignoreMovement: true });
    for (const [e, rc] of reach) {
      const cover = adjacentPowerAt(state, e, attackerSeat);
      const need = Math.max(0, rc.strength + dPoints + 1 - cover);
      if (need > 0) coverDeficit.set(e, need);
    }
  }

  const pickDefense = (): number | null => {
    let best: number | null = null;
    let bestDef = 0;
    for (const [tile, def] of defenseDeficit) {
      if (def > bestDef) {
        bestDef = def;
        best = tile;
      }
    }
    return best;
  };

  const pickCoverage = (): { city: number; recipient: number } | null => {
    let bestCity: number | null = null;
    let bestDef = 0;
    for (const [tile, def] of coverDeficit) {
      if (def > bestDef) {
        bestDef = def;
        bestCity = tile;
      }
    }
    if (bestCity === null) return null;
    for (const nb of neighborsOf(bestCity, geo)) {
      const s = state.tiles[nb].soldier;
      if (s && s.owner === attackerSeat && s.isLinked) return { city: bestCity, recipient: nb };
    }
    return null;
  };

  const pickOffense = (): { city: number; recipient: number } | null => {
    let bestCity: number | null = null;
    let bestDef = 0;
    for (const [tile, def] of offenseDeficit) {
      if (def > bestDef) {
        bestDef = def;
        bestCity = tile;
      }
    }
    if (bestCity === null) return null;
    // 选一个贴着该城、可加点的 A 连兵
    for (const nb of neighborsOf(bestCity, geo)) {
      const s = state.tiles[nb].soldier;
      if (s && s.owner === attackerSeat && s.isLinked) {
        return { city: bestCity, recipient: nb };
      }
    }
    return null;
  };

  const doDefense = (tile: number) => {
    add(tile, 1);
    // 给据点加点后，防御缺口减 1
    defenseDeficit.set(tile, Math.max(0, defenseDeficit.get(tile)! - 1));
  };

  const doOffense = (city: number, recipient: number) => {
    add(recipient, 1);
    // 该兵火力 +1；它对相邻的每个 D 据点/空城都贡献 1
    for (const nb of neighborsOf(recipient, geo)) {
      if (offenseDeficit.has(nb)) offenseDeficit.set(nb, Math.max(0, offenseDeficit.get(nb)! - 1));
      if (coverDeficit.has(nb)) coverDeficit.set(nb, Math.max(0, coverDeficit.get(nb)! - 1));
    }
  };

  const doCoverage = (recipient: number) => {
    add(recipient, 1);
    for (const nb of neighborsOf(recipient, geo)) {
      if (coverDeficit.has(nb)) coverDeficit.set(nb, Math.max(0, coverDeficit.get(nb)! - 1));
      if (offenseDeficit.has(nb)) offenseDeficit.set(nb, Math.max(0, offenseDeficit.get(nb)! - 1));
    }
  };

  const order: Array<'defense' | 'coverage' | 'offense'> =
    mode === 'offense-first'
      ? ['offense', 'coverage', 'defense']
      : ['defense', 'coverage', 'offense'];

  let guard = 0;
  while (remaining > 0 && guard++ < 500) {
    let acted = false;
    for (const phase of order) {
      const map = phase === 'defense' ? defenseDeficit : phase === 'coverage' ? coverDeficit : offenseDeficit;
      const totalDef = [...map.values()].reduce((a, b) => a + b, 0);
      if (totalDef <= 0) continue;
      if (phase === 'defense') {
        const t = pickDefense();
        if (t !== null) {
          doDefense(t);
          acted = true;
          break;
        }
      } else if (phase === 'coverage') {
        const p = pickCoverage();
        if (p) {
          doCoverage(p.recipient);
          acted = true;
          break;
        }
      } else {
        const p = pickOffense();
        if (p) {
          doOffense(p.city, p.recipient);
          acted = true;
          break;
        }
      }
    }
    if (!acted) break;
  }

  // 还有剩余点：给 A 据点（更耐打）或任意连兵
  if (remaining > 0) {
    for (const t of aCities) {
      if (remaining <= 0) break;
      add(t, remaining);
    }
  }
  if (remaining > 0) {
    for (let i = 0; i < state.tiles.length && remaining > 0; i++) {
      const s = state.tiles[i].soldier;
      if (s && s.owner === attackerSeat && s.isLinked) add(i, remaining);
    }
  }

  return aggregate(allocs);
}
