// threat.ts — 双侧全盘威胁热力图（势能/梯度模型 + 1 对 1 交换枚举）
//
// 口径（2026-12-14 确认）：
//   · 势能 = 我方兵兵力（连兵 strength−1 / 断兵 strength）；梯度 = 进格消耗
//     （空格/野生 1、敌方兵 strength+1、己方兵/阻挡/整块山地不可过）。
//   · 一个兵可以沿路径连续攻击多个敌兵：路径上每个敌兵格都扣一次梯度，剩余势能继续。
//   · 威胁值 Th[side][t] = Σ 该侧所有"可动兵"投送到 t 的进攻力（多兵同攻可叠加：失败进攻按
//     reducer 会扣防守方 strength−power）。
//   · t 上有敌兵时，投送力取"从相邻格发起"的最大值（attack 是邻格发起、不是走进目标格）。
//   · 交换枚举：我方相邻兵对敌兵的 chip（power<S）/ exch（power==S，双方死、格变空）/
//     occupy（power>S，击杀并占位）三种操作，用真实 reducer 结算后重算双侧场，逐格取 max。
//     每个操作只允许"已相邻"的兵发起（不先移动），这是 v1 的保守限制。
import { TERRAIN, TERRAIN_PROPS, isFullBreak, neighborsOf, applyIntent } from '@dl/shared';
import type { GameState } from '@dl/shared';
import { tStart, tEnd } from './perf.js';

const TILE_OWNER_EMPTY = -1;

export interface ThreatOptions {
  /** 是否做交换枚举（默认 true） */
  includeOps?: boolean;
  /** 每侧枚举的交换操作上限（默认 16） */
  maxOps?: number;
  /** 视角座位（默认取第一个存活势力） */
  seat?: number;
  /** 交换修正用全量重算（默认 true；false = 增量路径，实测更慢，仅留作对拍） */
  exact?: boolean;
}

export interface ThreatField {
  /** 每格：我方投送进攻力之和 */
  me: Float64Array;
  /** 每格：敌方投送进攻力之和 */
  opp: Float64Array;
  /** 实际枚举并采用过的交换操作（诊断） */
  ops: SwapOp[];
  /** 每侧的基础场（未做交换）的格数统计（诊断） */
  coverage: { me: number; opp: number };
}

export interface SwapOp {
  side: number;
  soldier: number;
  target: number;
  kind: 'chip' | 'exch' | 'occupy';
  power: number;
  /** 该操作让本侧威胁场提升的总量（逐格 ΔTh 之和） */
  gain: number;
}

interface Geo {
  rows: number;
  columns: number;
  cylindrical: boolean;
}

function geoOf(state: GameState): Geo {
  return { rows: state.rows, columns: state.columns, cylindrical: state.cylindrical };
}

/**
 * 「轮到 `seat` 时」的局面副本：给该侧兵发移动力（连兵 1 兵力除外），
 * 并按地形刷新全部 counter（与 PREPARE 相位同口径）。
 * 威胁场的语义是"下一回合它能做什么"，不是"现在它能做什么"——
 * 后者会因 `hasMovement` 已被消耗而系统性偏袒当前行动方。
 */
export function refreshForThreat(state: GameState, seat: number): GameState {
  const tiles = state.tiles.map((t) => {
    const s = t.soldier;
    if (!s) return t;
    const terrainCounter = TERRAIN_PROPS[t.terrain]?.counter ?? 0;
    const counter = s.owner === 255 ? s.counter : terrainCounter;
    const movable =
      s.owner === seat && !(s.isLinked && s.strength === 1) ? true : s.hasMovement;
    return { terrain: t.terrain, soldier: { ...s, counter, hasMovement: movable } };
  });
  return { ...state, tiles };
}

/** 单个兵的最大剩余进攻力场（-1 = 不可达）。语义与 battlefield.battleReach 的单源版本一致。 */
export function soldierField(state: GameState, from: number, seat: number): Float64Array {
  return soldierFieldWithPrev(state, from, seat).best;
}

/** 同上，额外返回最短路径的前驱（用于"先移动再攻击"的意图重建）。 */
export function soldierFieldWithPrev(
  state: GameState,
  from: number,
  seat: number,
): { best: Float64Array; prev: Int32Array } {
  const n = state.tiles.length;
  const geo = geoOf(state);
  const best = new Float64Array(n).fill(-1);
  const prev = new Int32Array(n).fill(-1);
  const s = state.tiles[from].soldier;
  if (!s || s.owner !== seat || !s.hasMovement) return { best, prev };
  const linked = s.isLinked;
  if (linked && s.strength === 1) return { best, prev }; // 1 兵力连兵不可动
  const power = linked ? s.strength - 1 : s.strength;
  if (power <= 0) return { best, prev };
  best[from] = power;

  const enterCost = (tile: number): number => {
    if (isFullBreak(state.tiles[tile].terrain)) return -1;
    const so = state.tiles[tile].soldier;
    if (!so) return 1; // 空格
    if (so.owner === seat) return -1; // 己方兵格不可进入
    if (so.owner === 255) return -1; // 阻挡
    if (so.owner === 0) return 1; // 野生
    return so.strength + 1; // 敌方兵：击杀代价（含反击）
  };

  if (!linked) {
    // 断兵：只能走一步（与 battleReach 同口径）
    for (const nb of neighborsOf(from, geo)) {
      const cost = enterCost(nb);
      if (cost < 0) continue;
      const rem = power - cost;
      if (rem >= 0 && rem > best[nb]) {
        best[nb] = rem;
        prev[nb] = from;
      }
    }
    return { best, prev };
  }

  // 连兵：最大堆 Dijkstra
  const heapRem: number[] = [];
  const heapTile: number[] = [];
  const push = (rem: number, tile: number): void => {
    heapRem.push(rem);
    heapTile.push(tile);
    let i = heapRem.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heapRem[p] >= heapRem[i]) break;
      [heapRem[p], heapRem[i]] = [heapRem[i], heapRem[p]];
      [heapTile[p], heapTile[i]] = [heapTile[i], heapTile[p]];
      i = p;
    }
  };
  const pop = (): [number, number] => {
    const rem = heapRem[0];
    const tile = heapTile[0];
    const lastR = heapRem.pop()!;
    const lastT = heapTile.pop()!;
    if (heapRem.length > 0) {
      heapRem[0] = lastR;
      heapTile[0] = lastT;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < heapRem.length && heapRem[l] > heapRem[m]) m = l;
        if (r < heapRem.length && heapRem[r] > heapRem[m]) m = r;
        if (m === i) break;
        [heapRem[m], heapRem[i]] = [heapRem[i], heapRem[m]];
        [heapTile[m], heapTile[i]] = [heapTile[i], heapTile[m]];
        i = m;
      }
    }
    return [rem, tile];
  };

  push(power, from);
  while (heapRem.length > 0) {
    const [rem, tile] = pop();
    if (rem < best[tile]) continue; // 过期项
    for (const nb of neighborsOf(tile, geo)) {
      const cost = enterCost(nb);
      if (cost < 0) continue;
      const next = rem - cost;
      if (next >= 0 && next > best[nb]) {
        best[nb] = next;
        prev[nb] = tile;
        push(next, nb);
      }
    }
  }
  return { best, prev };
}

/** 从 from 到 to 的最短路径的意图序列（MOVE / 途中 ATTACK），不含对终点格的攻击 */
function pathIntents(state: GameState, from: number, to: number, prev: Int32Array): Array<{ intentType: 'MOVE' | 'ATTACK'; from: number; to: number }> | null {
  if (from === to) return [];
  const chain: number[] = [];
  let cur = to;
  let guard = 0;
  while (cur !== from) {
    if (cur < 0 || guard++ > 200) return null;
    chain.push(cur);
    cur = prev[cur];
  }
  chain.push(from);
  chain.reverse();
  const intents: Array<{ intentType: 'MOVE' | 'ATTACK'; from: number; to: number }> = [];
  for (let i = 0; i + 1 < chain.length; i++) {
    const a = chain[i];
    const b = chain[i + 1];
    const occupied = state.tiles[b].soldier;
    intents.push({ intentType: occupied ? 'ATTACK' : 'MOVE', from: a, to: b });
  }
  return intents;
}

/** 顺序应用意图，返回最终局面；任一失败返回 null */
function applyIntents(state: GameState, seat: number, intents: Array<{ intentType: string; from: number; to: number }>): GameState | null {
  let cur = state;
  for (const it of intents) {
    const r = applyIntent(cur, {
      actor: { kind: 'PLAYER', seat },
      intent: it as { intentType: 'MOVE' | 'ATTACK'; from: number; to: number },
    });
    if (!r.ok) return null;
    cur = r.state;
  }
  return cur;
}

/** 某格子 t 上"某兵可投送的进攻力"：空格=到达力；敌兵格=相邻格到达力的最大值 */
function powerToTile(
  state: GameState,
  field: Float64Array,
  tile: number,
  seat: number,
  geo: Geo,
): number {
  const so = state.tiles[tile].soldier;
  if (so && so.owner === seat) return -1; // 己方格不作为目标
  if (so) {
    // 敌兵/中立兵：从相邻格发起
    let best = -1;
    for (const nb of neighborsOf(tile, geo)) {
      const p = field[nb];
      if (p >= 0 && p > best) best = p;
    }
    // 已在目标格（不进占）的情形不计（攻击必须从相邻格发起）
    return best;
  }
  return field[tile];
}

/** 单个兵的场条目（源格 + 剩余进攻力场 + 前驱） */
interface Entry {
  tile: number;
  field: Float64Array;
  prev: Int32Array;
}

/** 该侧全部可动兵的场条目 */
function entriesOf(state: GameState, seat: number): Entry[] {
  const n = state.tiles.length;
  const out: Entry[] = [];
  for (let i = 0; i < n; i++) {
    const s = state.tiles[i].soldier;
    if (!s || s.owner !== seat || !s.hasMovement) continue;
    if (s.isLinked && s.strength === 1) continue;
    const { best, prev } = soldierFieldWithPrev(state, i, seat);
    out.push({ tile: i, field: best, prev });
  }
  return out;
}

/** 由场条目聚合出全盘威胁场 */
function aggregateWith(state: GameState, seat: number, entries: Entry[]): Float64Array {
  const n = state.tiles.length;
  const geo = geoOf(state);
  const th = new Float64Array(n);
  for (const e of entries) {
    for (let t = 0; t < n; t++) {
      const p = powerToTile(state, e.field, t, seat, geo);
      if (p > 0) th[t] += p;
    }
  }
  return th;
}

/** 某侧的全盘威胁场（未做交换）= 条目聚合 */
function baseField(state: GameState, seat: number): Float64Array {
  return aggregateWith(state, seat, entriesOf(state, seat));
}

/** 两个局面之间有变化的格子（兵出现/消失/兵力/反击改变） */
function changedTiles(a: GameState, b: GameState): number[] {
  const out: number[] = [];
  for (let i = 0; i < a.tiles.length; i++) {
    const sa = a.tiles[i].soldier;
    const sb = b.tiles[i].soldier;
    if (!sa && !sb) continue;
    if (!sa || !sb) {
      out.push(i);
      continue;
    }
    if (sa.owner !== sb.owner || sa.strength !== sb.strength || sa.counter !== sb.counter) out.push(i);
  }
  return out;
}

/**
 * 增量聚合：只重算「受该操作影响」的兵——出手兵，以及能打到/走进任一被改动格的兵；
 * 其余兵沿用基线场。逐格等价于全量重算（见威胁场对拍）。
 */
function incrementalAgg(
  baseState: GameState,
  op: { soldier: number; target: number; next: GameState },
  seat: number,
  baseEntries: Entry[],
  baseAgg: Float64Array,
): Float64Array {
  const n = baseState.tiles.length;
  const geo = geoOf(baseState);
  const changed = changedTiles(baseState, op.next);
  if (changed.length === 0) return Float64Array.from(baseAgg);

  const changedSet = new Set(changed);
  const affected = (e: Entry): boolean => {
    if (e.tile === op.soldier) return true;
    for (const t of changed) {
      if (e.field[t] >= 0) return true;
      for (const nb of neighborsOf(t, geo)) if (e.field[nb] >= 0) return true;
    }
    return false;
  };

  /** 该条目在 next 里的落点（死亡 → null） */
  const nextTileOf = (e: Entry): number | null => {
    const movable = (tile: number): boolean => {
      const s = op.next.tiles[tile].soldier;
      return !!s && s.owner === seat && s.hasMovement && !(s.isLinked && s.strength === 1);
    };
    if (e.tile === op.soldier) {
      if (movable(op.target)) return op.target;
      if (movable(e.tile)) return e.tile;
      return null;
    }
    return movable(e.tile) ? e.tile : null;
  };

  const delta = new Float64Array(n);
  const recomputed = new Map<number, Float64Array | null>();
  const fieldOf = (e: Entry): Float64Array | null => {
    const key = e.tile;
    if (!recomputed.has(key)) {
      const tile = nextTileOf(e);
      recomputed.set(key, tile === null ? null : soldierField(op.next, tile, seat));
    }
    return recomputed.get(key) ?? null;
  };

  for (const e of baseEntries) {
    const isAffected = affected(e);
    const fNext = isAffected ? fieldOf(e) : null;
    for (let t = 0; t < n; t++) {
      if (!isAffected && !changedSet.has(t)) continue;
      const oldP = powerToTile(baseState, e.field, t, seat, geo);
      const newP = fNext ? powerToTile(op.next, fNext, t, seat, geo) : -1;
      const d = Math.max(0, newP) - Math.max(0, oldP);
      if (d !== 0) delta[t] += d;
    }
  }

  const out = new Float64Array(n);
  for (let t = 0; t < n; t++) {
    const v = baseAgg[t] + delta[t];
    out[t] = v > 0 ? v : 0;
  }
  return out;
}

/**
 * 枚举 1 对 1 交换操作：允许**先沿最短路移动再攻击**（沿途中途敌兵按路径里的 ATTACK 结算），
 * 用真实 reducer 执行整套意图，返回结算后的局面。
 */
function enumerateSwapOps(
  state: GameState,
  seat: number,
  maxOps: number,
  entries: Entry[],
): Array<{ soldier: number; target: number; kind: SwapOp['kind']; power: number; next: GameState }> {
  const geo = geoOf(state);
  const enemies: number[] = [];
  for (let t = 0; t < state.tiles.length; t++) {
    const so = state.tiles[t].soldier;
    if (so && so.owner !== seat && so.owner !== 0 && so.owner !== 255) enemies.push(t);
  }
  const out: Array<{ soldier: number; target: number; kind: SwapOp['kind']; power: number; next: GameState }> = [];
  for (const en of entries) {
    if (out.length >= maxOps) break;
    const i = en.tile;
    const best = en.field;
    const prev = en.prev;
    for (const e of enemies) {
      if (out.length >= maxOps) break;
      // 取"到达力最大"的相邻格作为攻击发起点
      let bn = -1;
      let bp = -1;
      for (const nb of neighborsOf(e, geo)) {
        if (best[nb] > bp) {
          bp = best[nb];
          bn = nb;
        }
      }
      if (bp < 1) continue;
      const path = pathIntents(state, i, bn, prev);
      if (!path) continue;
      if (path.some((p) => p.to === e || p.from === e)) continue; // 路径经过目标本身 → 不属于"从邻格发起"
      const intents = [...path, { intentType: 'ATTACK' as const, from: bn, to: e }];
      const next = applyIntents(state, seat, intents);
      if (!next) continue;
      const d = state.tiles[e].soldier!;
      const kind: SwapOp['kind'] = bp === d.strength ? 'exch' : bp < d.strength ? 'chip' : 'occupy';
      out.push({ soldier: i, target: e, kind, power: bp, next });
    }
  }
  return out;
}

function sumDiff(a: Float64Array, b: Float64Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) if (a[i] > b[i]) s += a[i] - b[i];
  return s;
}

/**
 * 双侧威胁热力图。`includeOps` 时每侧枚举单步交换，逐格取 max（不做叠加）。
 */
export function threatField(state: GameState, opts?: ThreatOptions): ThreatField {
  const __t = tStart();
  try {
    return threatFieldImpl(state, opts);
  } finally {
    tEnd('threatField', __t);
  }
}

function threatFieldImpl(state: GameState, opts?: ThreatOptions): ThreatField {
  const includeOps = opts?.includeOps ?? true;
  const maxOps = opts?.maxOps ?? 32;
  const seats = state.forces.filter((f) => f.alive).map((f) => f.seat);
  const seatMe = opts?.seat !== undefined && seats.includes(opts.seat) ? opts.seat : seats[0];
  const seatOpp = seats.find((s) => s !== seatMe) ?? seatMe;
  const n = state.tiles.length;

  // 「轮到某侧时」的局面：hasMovement 已按该侧刷新（见 refreshForThreat）
  const stateMe = refreshForThreat(state, seatMe);
  const stateOpp = refreshForThreat(state, seatOpp);
  const meBase = baseField(stateMe, seatMe);
  const oppBase = baseField(stateOpp, seatOpp);
  const me = Float64Array.from(meBase);
  const opp = Float64Array.from(oppBase);
  const ops: SwapOp[] = [];

  if (includeOps) {
    const exact = opts?.exact ?? true;
    for (const [seat, startState, target] of [
      [seatMe, stateMe, me] as const,
      [seatOpp, stateOpp, opp] as const,
    ]) {
      const baseEntries = entriesOf(startState, seat);
      const baseAgg = aggregateWith(startState, seat, baseEntries);
      const cands = enumerateSwapOps(startState, seat, maxOps, baseEntries);
      for (const c of cands) {
        const next = exact
          ? aggregateWith(c.next, seat, entriesOf(c.next, seat))
          : incrementalAgg(startState, c, seat, baseEntries, baseAgg);
        const gain = sumDiff(next, target);
        ops.push({ side: seat, soldier: c.soldier, target: c.target, kind: c.kind, power: c.power, gain });
        if (gain <= 0) continue;
        for (let t = 0; t < n; t++) if (next[t] > target[t]) target[t] = next[t];
        // 该操作也会改变对手的场（目标格被打空后对手投送变化）——v1 只更新本侧
      }
    }
  }

  let covMe = 0;
  let covOpp = 0;
  for (let t = 0; t < n; t++) {
    if (me[t] > 0) covMe++;
    if (opp[t] > 0) covOpp++;
  }
  return { me, opp, ops, coverage: { me: covMe, opp: covOpp } };
}

// ---------------------------------------------------------------------------
// 结构评分（手设 σ / 权重）
// ---------------------------------------------------------------------------

/** 饱和：线性到 1 */
function sigma(x: number): number {
  if (x <= 0) return 0;
  return Math.min(1, x);
}

export interface StructWeights {
  /** 敌方连兵（击杀收益） */
  wLinked: number;
  /** 敌方割点（残差） */
  wCut: number;
  /** 敌方据点（清盘推进） */
  wStronghold: number;
  /** 空格（控制/机动，权重低） */
  wEmpty: number;
  /** 我方兵被威胁的权重 */
  wMySoldier: number;
  /** 我方据点被威胁的权重 */
  wMyStronghold: number;
}

export const DEFAULT_STRUCT_WEIGHTS: StructWeights = {
  wLinked: 1,
  wCut: 1.5,
  wStronghold: 3,
  wEmpty: 0.5,
  wMySoldier: 1.5,
  wMyStronghold: 5,
};

export interface StructScore {
  /** 进攻侧：我能打成的价值 */
  off: number;
  /** 防守侧：我被威胁的价值 */
  def: number;
  /** off − def */
  net: number;
  coverage: { me: number; opp: number };
  ops: number;
}

/**
 * 结构评分（手设口径）：
 *   off = Σ_{敌方有价值格} w(t)·σ(Th_me[t] − 守方兵力)
 *   def = Σ_{我方有价值格} w(t)·σ(Th_opp[t] − 守方兵力)
 * 空格只计入 coverage，不进 off/def（`wEmpty` 留给热力图诊断）。
 */
export function structScore(
  state: GameState,
  field?: ThreatField,
  w: StructWeights = DEFAULT_STRUCT_WEIGHTS,
  seat?: number,
): StructScore {
  const f = field ?? threatField(state, { seat });
  const seats = state.forces.filter((x) => x.alive).map((x) => x.seat);
  const seatMe = seat !== undefined && seats.includes(seat) ? seat : seats[0];
  let off = 0;
  let def = 0;
  for (let t = 0; t < state.tiles.length; t++) {
    const tile = state.tiles[t];
    if (isFullBreak(tile.terrain)) continue;
    const so = tile.soldier;
    if (!so) {
      // 空格：没有守方，用「争夺裕度」= 双方投送力之差，衡量这块空地归谁
      const margin = f.me[t] - f.opp[t];
      if (margin > 0) off += w.wEmpty * sigma(margin);
      else def += w.wEmpty * sigma(-margin);
      continue;
    }
    if (so.owner === 0 || so.owner === 255) continue; // 中立/阻挡不参战
    const isMy = so.owner === seatMe;
    const isCity = tile.terrain === TERRAIN.CITY;
    if (!isMy) {
      const margin = f.me[t] - so.strength;
      if (margin <= 0) continue;
      off += (isCity ? w.wStronghold : w.wLinked) * sigma(margin);
    } else {
      const margin = f.opp[t] - so.strength;
      if (margin <= 0) continue;
      def += (isCity ? w.wMyStronghold : w.wMySoldier) * sigma(margin);
    }
  }
  return { off, def, net: off - def, coverage: f.coverage, ops: f.ops.length };
}
