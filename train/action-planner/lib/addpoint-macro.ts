// ADD_POINT 宏观特征：改良结构距离 + 威胁层 + 防守/占领层 + 网络切断 + 据点叫杀。
//
// 口径见 train/discuss/加点-宏观价值特征-技术文档.md。
// 本模块只读 GameState，不修改 reducer；输出用于 pair 模型输入 / 价值模型 / 规划器。
import {
  isNeutralOwner,
  isStrongholdTerrain,
  neighborsOf,
  TERRAIN,
} from '@dl/shared';
import type { BoardGeometry, GameState, SoldierState } from '@dl/shared';
import { computeNetworks, type Network } from '../../il-ppo/env/networks.js';

export const MACRO_STATE_DIM = 13;
export const MACRO_TARGET_DIM = 37;

const r3 = (value: number): number => Math.round(value * 1000) / 1000;
const clamp = (value: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, value));

export interface MacroPhaseFeatures {
  /** target tile -> MACRO_TARGET_DIM 维特征 */
  target: Map<number, number[]>;
  /** MACRO_STATE_DIM 维全局防守 / 叫杀特征 */
  state: number[];
  stats: {
    targets: number;
    ownSoldiers: number;
    enemySoldiers: number;
    ownNetworks: number;
    enemyNetworks: number;
    enemyStrongholds: number;
    enemyCallKill: number;
    enemyForceClear: number;
    ourCutFeasible: number;
    enemyCutResidual: number;
  };
}

interface SoldierRef {
  tile: number;
  owner: number;
  strength: number;
  isLinked: boolean;
  counter: number;
}

interface DistanceView {
  D: Map<number, Int16Array>;
  O: Map<number, Int16Array>;
}

interface CutThreatResult {
  feasibleCutCount: number;
  bestCutResidual: number;
  bestCutMargin: number;
}

interface StrongholdResult {
  count: number;
  killCount: number;
  callKill: boolean;
  forceClear: boolean;
  kill: Set<number>;
  lastKill: Set<number>;
}

function sameTeam(state: GameState, a: number, b: number): boolean {
  if (a === b) return true;
  if (isNeutralOwner(a) || isNeutralOwner(b)) return false;
  const fa = state.forces.find((force) => force.seat === a);
  const fb = state.forces.find((force) => force.seat === b);
  return !!fa && !!fb && fa.team === fb.team;
}

function buildNeighbors(state: GameState): number[][] {
  const geo: BoardGeometry = { rows: state.rows, columns: state.columns, cylindrical: state.cylindrical };
  return Array.from({ length: state.tiles.length }, (_, i) => neighborsOf(i, geo));
}

function contactMask(state: GameState, perspective: number, neighbors: number[][]): Uint8Array {
  const mask = new Uint8Array(state.tiles.length);
  for (let v = 0; v < state.tiles.length; v++) {
    for (const n of neighbors[v]) {
      if (state.tiles[n].terrain !== TERRAIN.CITY) continue;
      const soldier = state.tiles[n].soldier;
      if (soldier && !sameTeam(state, perspective, soldier.owner)) {
        mask[v] = 1;
        break;
      }
    }
  }
  return mask;
}

/**
 * 对某个“视角势力”计算改良结构距离。
 * 起点集合 = 所有有兵地块（含敌方），因为路线继续向深处时会从目标地块再出发。
 */
function buildDistanceView(
  state: GameState,
  perspective: number,
  neighbors: number[][],
): DistanceView {
  const n = state.tiles.length;
  const passable = new Uint8Array(n);
  const ocean = new Uint8Array(n);
  const land = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const terrain = state.tiles[i].terrain;
    passable[i] = terrain !== TERRAIN.MOUNTAIN && terrain !== TERRAIN.VOID ? 1 : 0;
    ocean[i] = terrain === TERRAIN.OCEAN ? 1 : 0;
    land[i] = passable[i] && !ocean[i] ? 1 : 0;
  }
  const contact = contactMask(state, perspective, neighbors);
  const D = new Map<number, Int16Array>();
  const O = new Map<number, Int16Array>();

  for (let start = 0; start < n; start++) {
    if (!state.tiles[start].soldier) continue;
    if (!passable[start]) continue;
    const d = new Int16Array(n).fill(-1);
    const o = new Int16Array(n).fill(-1);
    d[start] = 0;
    o[start] = 0;
    const qTile: number[] = [start];
    const qDist: number[] = [0];
    for (let head = 0; head < qTile.length; head++) {
      const u = qTile[head];
      const du = qDist[head];
      for (const v of neighbors[u]) {
        if (!passable[v]) continue;
        const nd = du + 1;
        if (d[v] < 0 || nd < d[v]) d[v] = nd;
        const terminal = (ocean[u] && land[v]) || contact[v];
        if (terminal) continue;
        if (o[v] < 0 || nd < o[v]) {
          o[v] = nd;
          qTile.push(v);
          qDist.push(nd);
        }
      }
    }
    D.set(start, d);
    O.set(start, o);
  }
  return { D, O };
}

function distance(view: DistanceView, from: number, to: number): number {
  return view.D.get(from)?.[to] ?? -1;
}

function attackPower(soldier: SoldierRef, d: number, emptyTarget: boolean): number {
  const arrival = soldier.strength - d;
  return emptyTarget ? arrival : arrival + (soldier.isLinked ? 0 : 1);
}

function permutations(indices: number[]): number[][] {
  if (indices.length <= 1) return [indices];
  const out: number[][] = [];
  for (let i = 0; i < indices.length; i++) {
    const rest = indices.slice(0, i).concat(indices.slice(i + 1));
    for (const tail of permutations(rest)) out.push([indices[i], ...tail]);
  }
  return out;
}

function canKillMask(
  attacker: SoldierRef,
  view: DistanceView,
  members: number[],
  strengths: number[],
  mask: number,
): boolean {
  if (mask === 0) return true;
  const indices: number[] = [];
  for (let i = 0; i < members.length; i++) if (mask & (1 << i)) indices.push(i);
  for (const order of permutations(indices)) {
    let prev = attacker.tile;
    let cost = 0;
    let ok = true;
    for (const index of order) {
      const d = distance(view, prev, members[index]);
      if (d < 0) {
        ok = false;
        break;
      }
      cost += d + strengths[index] - (attacker.isLinked ? 0 : 1);
      if (cost > attacker.strength) {
        ok = false;
        break;
      }
      prev = members[index];
    }
    if (ok) return true;
  }
  return false;
}

function killMasks(
  attacker: SoldierRef,
  view: DistanceView,
  members: number[],
  strengths: number[],
): number[] {
  const out: number[] = [];
  const total = 1 << members.length;
  for (let mask = 1; mask < total; mask++) {
    if (canKillMask(attacker, view, members, strengths, mask)) out.push(mask);
  }
  return out;
}

function coveredByMasks(attackers: SoldierRef[], masks: number[][], memberCount: number): boolean {
  const full = (1 << memberCount) - 1;
  let reachable = new Uint8Array(1 << memberCount);
  reachable[0] = 1;
  for (let ai = 0; ai < attackers.length; ai++) {
    const next = reachable.slice();
    for (let mask = 0; mask <= full; mask++) {
      if (!reachable[mask]) continue;
      for (const k of masks[ai]) next[mask | k] = 1;
    }
    reachable = next;
  }
  return reachable[full] === 1;
}

function stage2Feasible(
  attackers: SoldierRef[],
  views: Map<number, DistanceView>,
  members: number[],
  strengths: number[],
  powers: number[][],
): boolean {
  const m = members.length;
  const top = members.map((_, index) => attackers
    .map((attacker, ai) => ({ ai, w: powers[ai][index] }))
    .filter((item) => item.w >= 1 && item.w < strengths[index])
    .sort((a, b) => b.w - a.w)
    .slice(0, 2));

  const full = (1 << m) - 1;
  let found = false;

  const rec = (index: number, used: Set<number>, reduced: number[]): void => {
    if (found) return;
    if (index === m) {
      const remaining = attackers
        .map((_, ai) => ai)
        .filter((ai) => !used.has(ai));
      const masks: number[][] = [];
      for (const ai of remaining) {
        masks.push(killMasks(attackers[ai], views.get(attackers[ai].owner)!, members, reduced));
      }
      let reachable = new Uint8Array(1 << m);
      reachable[0] = 1;
      for (const list of masks) {
        const next = reachable.slice();
        for (let mask = 0; mask <= full; mask++) {
          if (!reachable[mask]) continue;
          for (const k of list) next[mask | k] = 1;
        }
        reachable = next;
      }
      if (reachable[full] === 1) found = true;
      return;
    }

    const list = top[index];
    if (list.length === 0) {
      // 该成员没有可用消耗兵；只能保持原兵力，交给后续 cover。
      const next = reduced.slice();
      rec(index + 1, used, next);
      return;
    }

    const subsets = 1 << list.length;
    for (let subset = 0; subset < subsets; subset++) {
      let drain = 0;
      let ok = true;
      const nextUsed = new Set(used);
      for (let j = 0; j < list.length; j++) {
        if (!(subset & (1 << j))) continue;
        const { ai, w } = list[j];
        if (nextUsed.has(ai)) {
          ok = false;
          break;
        }
        nextUsed.add(ai);
        drain += w;
      }
      if (!ok) continue;
      const nextReduced = reduced.slice();
      if (drain > 0) {
        if (drain >= strengths[index]) nextReduced[index] = 0;
        else nextReduced[index] = strengths[index] - drain;
      }
      rec(index + 1, nextUsed, nextReduced);
      if (found) return;
    }
  };

  rec(0, new Set<number>(), strengths.slice());
  return found;
}

function evaluateCutThreat(
  state: GameState,
  attackers: SoldierRef[],
  networks: Network[],
  views: Map<number, DistanceView>,
): CutThreatResult {
  let feasibleCutCount = 0;
  let bestCutResidual = 0;
  let bestCutMargin = 0;

  for (const network of networks) {
    for (const cut of network.cutSets) {
      const members = cut.removed;
      if (members.length === 0 || members.length > 3) continue;
      const strengths = members.map((tile) => state.tiles[tile].soldier?.strength ?? 0);
      if (strengths.some((value) => value <= 0)) continue;

      const powers: number[][] = attackers.map((attacker) => {
        const view = views.get(attacker.owner);
        if (!view) return members.map(() => 0);
        return members.map((tile) => {
          const d = distance(view, attacker.tile, tile);
          return d < 0 ? 0 : Math.max(0, attackPower(attacker, d, false));
        });
      });

      // 阶段 1：总攻力必要条件（便宜，先做）。
      let totalOk = true;
      for (let i = 0; i < members.length; i++) {
        let total = 0;
        for (let ai = 0; ai < attackers.length; ai++) total += powers[ai][i];
        if (total < strengths[i]) {
          totalOk = false;
          break;
        }
      }
      if (!totalOk) continue;

      // 阶段 0：基础子集覆盖。
      const masks: number[][] = [];
      for (let ai = 0; ai < attackers.length; ai++) {
        masks.push(killMasks(attackers[ai], views.get(attackers[ai].owner)!, members, strengths));
      }
      let feasible = coveredByMasks(attackers, masks, members.length);

      // 阶段 2：消耗反击回退。
      if (!feasible) feasible = stage2Feasible(attackers, views, members, strengths, powers);
      if (!feasible) continue;

      feasibleCutCount += 1;
      bestCutResidual = Math.max(bestCutResidual, cut.residual);

      let margin = Number.POSITIVE_INFINITY;
      for (let i = 0; i < members.length; i++) {
        let maxPower = 0;
        for (let ai = 0; ai < attackers.length; ai++) maxPower = Math.max(maxPower, powers[ai][i]);
        margin = Math.min(margin, maxPower - strengths[i]);
      }
      if (Number.isFinite(margin)) bestCutMargin = Math.max(bestCutMargin, margin);
    }
  }

  return { feasibleCutCount, bestCutResidual, bestCutMargin };
}

function evaluateStrongholds(
  state: GameState,
  seat: number,
  enemySeats: Set<number>,
  ownSoldiers: SoldierRef[],
  ownView: DistanceView,
): StrongholdResult {
  const forceStrongholds = new Map<number, number>();
  const enemyStrongholds: number[] = [];
  for (let t = 0; t < state.tiles.length; t++) {
    const soldier = state.tiles[t].soldier;
    if (!soldier || !enemySeats.has(soldier.owner)) continue;
    if (!isStrongholdTerrain(state.tiles[t].terrain)) continue;
    enemyStrongholds.push(t);
    forceStrongholds.set(soldier.owner, (forceStrongholds.get(soldier.owner) ?? 0) + 1);
  }

  const kill = new Set<number>();
  const lastKill = new Set<number>();
  for (const target of enemyStrongholds) {
    const defender = state.tiles[target].soldier!;
    let power = 0;
    for (const attacker of ownSoldiers) {
      const d = distance(ownView, attacker.tile, target);
      if (d !== 1) continue;
      power += Math.max(0, attackPower(attacker, d, false));
    }
    if (power >= defender.strength) {
      kill.add(target);
      if ((forceStrongholds.get(defender.owner) ?? 0) === 1) lastKill.add(target);
    }
  }

  const count = enemyStrongholds.length;
  const killCount = kill.size;
  const callKill = count > 0 && killCount === count;
  return {
    count,
    killCount,
    callKill,
    forceClear: lastKill.size > 0,
    kill,
    lastKill,
  };
}

function targetBaseFeatures(state: GameState, tile: number): number[] {
  const terrain = state.tiles[tile].terrain;
  const soldier = state.tiles[tile].soldier;
  return [
    terrain === TERRAIN.PLAIN ? 1 : 0,
    terrain === TERRAIN.CITY ? 1 : 0,
    terrain === TERRAIN.OCEAN ? 1 : 0,
    !soldier ? 1 : 0,
    soldier && isStrongholdTerrain(terrain) ? 1 : 0,
    soldier && isNeutralOwner(soldier.owner) ? 1 : 0,
  ];
}

/**
 * 计算一个 ADD_POINT 局面的宏观特征。
 * 输入应是第一轮防守分配之后的局面（与 pair 候选同一时点）。
 */
export function buildMacroPhase(state: GameState, seat: number): MacroPhaseFeatures {
  const neighbors = buildNeighbors(state);
  const n = state.tiles.length;
  const enemySeats = new Set(
    state.forces
      .filter((force) => force.exists && force.alive && force.seat !== seat)
      .map((force) => force.seat),
  );

  const ownSoldiers: SoldierRef[] = [];
  const enemySoldiers: SoldierRef[] = [];
  const allSoldiers: SoldierRef[] = [];
  const owners = new Set<number>([seat]);
  for (let tile = 0; tile < n; tile++) {
    const soldier = state.tiles[tile].soldier;
    if (!soldier) continue;
    const ref: SoldierRef = {
      tile,
      owner: soldier.owner,
      strength: soldier.strength,
      isLinked: soldier.isLinked,
      counter: soldier.counter,
    };
    allSoldiers.push(ref);
    owners.add(soldier.owner);
    if (soldier.owner === seat) ownSoldiers.push(ref);
    else if (enemySeats.has(soldier.owner)) enemySoldiers.push(ref);
  }

  const views = new Map<number, DistanceView>();
  for (const owner of owners) views.set(owner, buildDistanceView(state, owner, neighbors));
  const ownView = views.get(seat)!;

  const networks = computeNetworks(state, {
    rows: state.rows,
    columns: state.columns,
    cylindrical: state.cylindrical,
  }, neighbors);
  const ownNetworks = networks.filter((network) => network.owner === seat);
  const enemyNetworks = networks.filter((network) => enemySeats.has(network.owner));

  const ourCut = evaluateCutThreat(state, ownSoldiers, enemyNetworks, views);
  const enemyCut = evaluateCutThreat(state, enemySoldiers, ownNetworks, views);
  const strongholds = evaluateStrongholds(state, seat, enemySeats, ownSoldiers, ownView);

  // 目标集合 T：所有可通行且非我方兵的地块。
  const targets: number[] = [];
  for (let tile = 0; tile < n; tile++) {
    const soldier = state.tiles[tile].soldier;
    if (soldier && soldier.owner === seat) continue;
    const terrain = state.tiles[tile].terrain;
    if (terrain === TERRAIN.MOUNTAIN || terrain === TERRAIN.VOID) continue;
    targets.push(tile);
  }

  // 网络健壮性：空据点最近我方网络 / 可合并网络数。
  const networkInfo = new Map<number, {
    anchorGain: number;
    mergeCount: number;
    size: number;
    strongholds: number;
    minCut: number;
    cutCount: number;
    maxResidual: number;
  }>();
  for (const tile of targets) {
    if (!isStrongholdTerrain(state.tiles[tile].terrain) || state.tiles[tile].soldier) continue;
    let nearest: Network | null = null;
    let nearestDist = Number.POSITIVE_INFINITY;
    let mergeCount = 0;
    for (const network of ownNetworks) {
      let best = Number.POSITIVE_INFINITY;
      for (const member of network.members) {
        const d = distance(ownView, member, tile);
        if (d >= 0 && d < best) best = d;
      }
      if (best < nearestDist) {
        nearestDist = best;
        nearest = network;
      }
      if (best >= 0 && best <= 4) mergeCount++;
    }
    if (nearest) {
      const minCut = nearest.cutSets.length > 0
        ? Math.min(...nearest.cutSets.map((cut) => cut.size))
        : 0;
      const maxResidual = nearest.cutSets.length > 0
        ? Math.max(...nearest.cutSets.map((cut) => cut.residual))
        : 0;
      networkInfo.set(tile, {
        anchorGain: 1,
        mergeCount,
        size: nearest.members.length,
        strongholds: nearest.strongholds.length,
        minCut,
        cutCount: nearest.cutSets.length,
        maxResidual,
      });
    } else {
      networkInfo.set(tile, {
        anchorGain: 0,
        mergeCount: 0,
        size: 0,
        strongholds: 0,
        minCut: 0,
        cutCount: 0,
        maxResidual: 0,
      });
    }
  }

  const targetFeatures = new Map<number, number[]>();
  for (const tile of targets) {
    const tileState = state.tiles[tile];
    const empty = !tileState.soldier;

    let threatSum = 0;
    let count = 0;
    let minThreat = Number.POSITIVE_INFINITY;
    for (const attacker of ownSoldiers) {
      const d = distance(ownView, attacker.tile, tile);
      if (d < 0) continue;
      const w = attackPower(attacker, d, empty);
      if (w < 1) continue;
      threatSum += w;
      count += 1;
      minThreat = Math.min(minThreat, w);
    }
    if (count === 0) minThreat = 0;
    const sumMinusMin = count > 0 ? threatSum - minThreat : 0;

    let enemyThreat = 0;
    for (const attacker of enemySoldiers) {
      const view = views.get(attacker.owner);
      if (!view) continue;
      const d = distance(view, attacker.tile, tile);
      if (d < 0) continue;
      enemyThreat += Math.max(0, attackPower(attacker, d, empty));
    }

    let ownSupport = 0;
    for (const attacker of ownSoldiers) {
      const d = distance(ownView, attacker.tile, tile);
      if (d < 0) continue;
      ownSupport += Math.max(0, attackPower(attacker, d, empty));
    }

    const holdMargin = ownSupport - enemyThreat;
    const safe = enemyThreat === 0;
    const holdStrength = enemyThreat + 1;
    const isPlain = tileState.terrain === TERRAIN.PLAIN;
    const linkedGain = empty && isPlain && safe ? 1 : 0;
    const info = networkInfo.get(tile);
    const isEnemyStronghold = !empty && isStrongholdTerrain(tileState.terrain)
      && enemySeats.has(tileState.soldier!.owner);

    targetFeatures.set(tile, [
      r3(Math.min(1, threatSum / 100)),
      r3(Math.min(1, count / 10)),
      r3(Math.min(1, minThreat / 100)),
      r3(Math.min(1, sumMinusMin / 100)),
      r3(Math.min(1, enemyThreat / 100)),
      r3(Math.min(1, ownSupport / 100)),
      r3(clamp(holdMargin / 100, -1, 1)),
      safe ? 1 : 0,
      r3(Math.min(1, holdStrength / 100)),
      r3(Math.min(1, (enemyThreat + 1) / 100)),
      linkedGain,
      linkedGain,
      info?.anchorGain ?? 0,
      r3(Math.min(1, (info?.mergeCount ?? 0) / 4)),
      r3(Math.min(1, (info?.size ?? 0) / 50)),
      r3(Math.min(1, (info?.strongholds ?? 0) / 10)),
      r3((info?.minCut ?? 0) / 3),
      r3((info?.cutCount ?? 0) / 16),
      r3(Math.min(1, (info?.maxResidual ?? 0) / 50)),
      r3(Math.min(1, (() => {
        let power = 0;
        for (const attacker of ownSoldiers) {
          const d = distance(ownView, attacker.tile, tile);
          if (d !== 1) continue;
          power += Math.max(0, attackPower(attacker, d, false));
        }
        return power / 100;
      })())),
      strongholds.lastKill.has(tile) ? 1 : 0,
      strongholds.callKill ? 1 : 0,
      strongholds.forceClear ? 1 : 0,
      r3(Math.min(1, strongholds.count / 10)),
      r3(Math.min(1, strongholds.killCount / 10)),
      r3(Math.min(1, ourCut.feasibleCutCount / 16)),
      r3(Math.min(1, ourCut.bestCutResidual / 50)),
      r3(clamp(ourCut.bestCutMargin / 100, -1, 1)),
      isEnemyStronghold ? 1 : 0,
      empty && isStrongholdTerrain(tileState.terrain) ? 1 : 0,
      empty && isPlain ? 1 : 0,
      ...targetBaseFeatures(state, tile),
    ]);
  }

  // 全局防守特征。
  let enemyThreatSumTotal = 0;
  let enemyThreatMax = 0;
  let enemyCountMax = 0;
  let freeStrengthDiffTotal = 0;
  let lostLinkedCount = 0;
  let lostOceanCount = 0;
  let lostCoastalLinked = 0;
  let strongholdKill = 0;
  let oceanOwn = 0;
  let coastalPlainLinkedOwn = 0;
  let ownLinked = 0;
  let ownStrength = 0;
  for (const own of ownSoldiers) {
    ownStrength += own.strength;
    if (own.isLinked) ownLinked++;
    if (state.tiles[own.tile].terrain === TERRAIN.OCEAN) oceanOwn++;
    if (own.isLinked && state.tiles[own.tile].terrain === TERRAIN.PLAIN
      && neighbors[own.tile].some((n) => state.tiles[n].terrain === TERRAIN.OCEAN)) {
      coastalPlainLinkedOwn++;
    }

    let sum = 0;
    let cnt = 0;
    let min = Number.POSITIVE_INFINITY;
    for (const enemy of enemySoldiers) {
      const view = views.get(enemy.owner);
      if (!view) continue;
      const d = distance(view, enemy.tile, own.tile);
      if (d < 0) continue;
      const w = Math.max(0, attackPower(enemy, d, false));
      if (w < 1) continue;
      sum += w;
      cnt++;
      min = Math.min(min, w);
    }
    const sumMinusMin = cnt > 0 ? sum - min : 0;
    enemyThreatSumTotal += sum;
    enemyThreatMax = Math.max(enemyThreatMax, sum);
    enemyCountMax = Math.max(enemyCountMax, cnt);

    const counter = own.counter;
    const isStronghold = isStrongholdTerrain(state.tiles[own.tile].terrain);
    let free = 0;
    if (!isStronghold) {
      if (counter <= 0) free = Math.min(own.strength, sum);
      else free = Math.min(Math.max(0, own.strength - min), sumMinusMin);
    }
    freeStrengthDiffTotal += free;

    if (sum >= own.strength) {
      if (own.isLinked) lostLinkedCount++;
      if (state.tiles[own.tile].terrain === TERRAIN.OCEAN) lostOceanCount++;
      if (own.isLinked && state.tiles[own.tile].terrain === TERRAIN.PLAIN
        && neighbors[own.tile].some((n) => state.tiles[n].terrain === TERRAIN.OCEAN)) {
        lostCoastalLinked++;
      }
      if (isStronghold) strongholdKill++;
    }
  }

  const seaControl = oceanOwn + coastalPlainLinkedOwn;
  const seaControlLoss = lostOceanCount + lostCoastalLinked;
  const ownStrongholds = ownSoldiers.filter((soldier) => isStrongholdTerrain(state.tiles[soldier.tile].terrain)).length;

  const stateFeatures = [
    r3(Math.min(1, enemyThreatSumTotal / Math.max(1, ownStrength))),
    r3(Math.min(1, enemyThreatMax / 100)),
    r3(Math.min(1, enemyCountMax / 10)),
    r3(Math.min(1, freeStrengthDiffTotal / Math.max(1, ownStrength))),
    r3(Math.min(1, lostLinkedCount / Math.max(1, ownLinked))),
    r3(Math.min(1, lostOceanCount / Math.max(1, seaControl))),
    r3(Math.min(1, lostCoastalLinked / Math.max(1, seaControl))),
    r3(Math.min(1, seaControl / Math.max(1, ownSoldiers.length))),
    r3(Math.min(1, seaControlLoss / Math.max(1, seaControl))),
    r3(Math.min(1, enemyCut.bestCutResidual / Math.max(1, ownLinked))),
    r3(Math.min(1, strongholdKill / Math.max(1, ownStrongholds))),
    strongholds.callKill ? 1 : 0,
    strongholds.forceClear ? 1 : 0,
  ];

  return {
    target: targetFeatures,
    state: stateFeatures,
    stats: {
      targets: targets.length,
      ownSoldiers: ownSoldiers.length,
      enemySoldiers: enemySoldiers.length,
      ownNetworks: ownNetworks.length,
      enemyNetworks: enemyNetworks.length,
      enemyStrongholds: strongholds.count,
      enemyCallKill: strongholds.callKill ? 1 : 0,
      enemyForceClear: strongholds.forceClear ? 1 : 0,
      ourCutFeasible: ourCut.feasibleCutCount,
      enemyCutResidual: enemyCut.bestCutResidual,
    },
  };
}

/**
 * 把宏特征追加到 pair 特征。调用方保证 pair 的 targetTile 在 macro.target 里。
 */
export function appendMacroPairFeatures(
  pairFeatures: number[],
  macro: MacroPhaseFeatures,
  targetTile: number,
): number[] {
  const extra = macro.target.get(targetTile);
  if (!extra) return pairFeatures.concat(new Array(MACRO_TARGET_DIM).fill(0));
  return pairFeatures.concat(extra);
}

export function appendMacroStateFeatures(stateFeatures: number[], macro: MacroPhaseFeatures): number[] {
  return stateFeatures.concat(macro.state);
}

export function macroTargetDim(): number {
  return MACRO_TARGET_DIM;
}

export function macroStateDim(): number {
  return MACRO_STATE_DIM;
}
