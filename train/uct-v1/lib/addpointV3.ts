// addpointV3.ts — 加点策略 v3：多轮分配 × (位置, x∈1..剩余) 全扫 × ΔΦ+λκΔnet+(1−λ)κΔgrow
//
// 口径（2026-12-14 定稿）：
//   · 动作空间 = (位置, x)，x 取遍 1..当前剩余点数；一次决策可多轮（maxRounds）。
//   · score = gain − ρ·spend（surplus），存点 ≡ 0；gain = ΔΦ + λκ_net·Δnet + (1−λ)κ_grow·max(0,Δgrow)。
//   · λ(t) = clamp(0.15·turn, 0, 1)（全局 turn）。
//   · 每轮先用 ΔΦ 全扫（便宜），只对 ΔΦ 前 topForFullScore 个候选算 net/grow（贵）。
import { TERRAIN, applyIntent, hexDistance, neighborsOf } from '@dl/shared';
import type { GameState, PlayerIntent } from '@dl/shared';
import { phiValue } from './phi.js';
import { threatField, structScore, soldierField, DEFAULT_STRUCT_WEIGHTS, type StructWeights } from './threat.js';
import { extractBoard } from './board.js';
import { linkedSet, linkedSetAfterRemoval } from './battlefield.js';
import { tStart, tEnd } from './perf.js';

export interface AddPointV3Options {
  /** Δnet → Φ 单位换算系数 */
  kappa?: number;
  /** Δgrow → Φ 单位换算系数（非零口径标定） */
  kappaGrow?: number;
  /** λ(t)，默认 clamp(0.15·turn, 0, 1) */
  lambdaAt?: (turn: number) => number;
  w?: StructWeights;
  /** 发育候选是否做一回合前瞻 */
  growthLookahead?: boolean;
  /** 评分口径：surplus（默认）/ roi / absolute */
  scoreMode?: 'surplus' | 'roi' | 'absolute';
  /** ρ = 保留 1 点的边际价值 */
  pointHurdle?: number;
  /** 最多分配轮数（默认 2） */
  maxRounds?: number;
  /** 每轮算 net/grow 的候选数（默认 3） */
  topForFullScore?: number;
}

export interface AddPointCandidate {
  label: string;
  alloc: Array<{ tile: number; amount: number }>;
  spend: number;
  dPhi: number;
  dNet: number;
  dGrow: number;
  dGrowPos: number;
  roi: number;
  score: number;
}

export interface AddPointV3Result {
  intents: PlayerIntent[];
  chosen: string;
  candidates: AddPointCandidate[];
  lambda: number;
  kappa: number;
  rounds: number;
}

/** 诊断计数：planAddPointsV3 的调用次数（每回合 1 次；树内每个 END_TURN 展开各 1 次） */
export let v3CallCount = 0;
export function resetV3CallCount(): void {
  v3CallCount = 0;
}

function defaultLambda(turn: number): number {
  const x = 0.15 * turn;
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

function applyPoints(state: GameState, seat: number, tile: number, amount: number): GameState | null {
  if (amount <= 0) return null;
  const r = applyIntent(state, {
    actor: { kind: 'PLAYER', seat },
    intent: { intentType: 'ADD_POINT', coordinate: tile, amount },
  });
  return r.ok ? r.state : null;
}

/**
 * 发育前瞻：强制进入 ACTION、给该兵移动力，模拟它铺一格，取 Φ 最优的落点。
 */
function spreadForward(state: GameState, seat: number, tile: number): GameState | null {
  const geo = { rows: state.rows, columns: state.columns, cylindrical: state.cylindrical };
  const tiles = state.tiles.map((t, i) =>
    i === tile && t.soldier ? { terrain: t.terrain, soldier: { ...t.soldier, hasMovement: true } } : t,
  );
  const forced: GameState = { ...state, phase: 'ACTION', tiles };
  const s = forced.tiles[tile].soldier;
  if (!s || s.owner !== seat) return null;
  let best: GameState | null = null;
  let bestPhi = -Infinity;
  for (const nb of neighborsOf(tile, geo)) {
    const tt = forced.tiles[nb];
    if (tt.soldier) continue;
    if (tt.terrain !== TERRAIN.PLAIN && tt.terrain !== TERRAIN.CITY) continue;
    const r = applyIntent(forced, {
      actor: { kind: 'PLAYER', seat },
      intent: { intentType: 'MOVE', from: tile, to: nb },
    });
    if (!r.ok) continue;
    const pv = phiValue({ state: r.state, seat });
    if (pv > bestPhi) {
      bestPhi = pv;
      best = r.state;
    }
  }
  return best;
}

interface Position {
  kind: 'def' | 'atk' | 'grow' | 'clear';
  tile: number;
  target?: number;
  note: string;
}

/** 位置候选：防守割点 / 进攻泵兵 / 发育兵 / 清盘兵 */
function positionsOf(state: GameState, seat: number, field0: ReturnType<typeof threatField>, maxEach: number): Position[] {
  const geo = { rows: state.rows, columns: state.columns, cylindrical: state.cylindrical };
  const out: Position[] = [];
  const myLinked: number[] = [];
  for (let t = 0; t < state.tiles.length; t++) {
    const s = state.tiles[t].soldier;
    if (s && s.owner === seat && s.isLinked) myLinked.push(t);
  }
  if (myLinked.length === 0) return out;

  // 防守
  const b = extractBoard(state);
  const linked = linkedSet(b, seat);
  const defs = myLinked
    .map((t) => {
      const s = state.tiles[t].soldier!;
      const threat = field0.opp[t];
      const need = Math.ceil(threat + 1 - s.strength);
      const after = linkedSetAfterRemoval(b, seat, new Set([t]));
      const loss = linked.size - after.size;
      return { t, need, loss, ratio: need > 0 ? loss / need : -Infinity };
    })
    .filter((d) => d.need > 0)
    .sort((a, c) => c.ratio - a.ratio || c.loss - a.loss || a.t - c.t);
  for (const d of defs.slice(0, maxEach)) out.push({ kind: 'def', tile: d.t, note: `防守·${d.t}·need${d.need}` });

  // 进攻
  const atk: Array<{ t: number; tile: number; need: number; base: number }> = [];
  for (let t = 0; t < state.tiles.length; t++) {
    const s = state.tiles[t].soldier;
    if (!s || s.owner === seat || s.owner === 0 || s.owner === 255) continue;
    const cur = field0.me[t];
    if (cur <= 0 || cur >= s.strength) continue;
    const need = Math.ceil(s.strength - cur);
    let bestTile = -1;
    let bestPower = -1;
    for (const mt of myLinked) {
      const f = soldierField(state, mt, seat);
      let p = -1;
      for (const nb of neighborsOf(t, geo)) if (f[nb] > p) p = f[nb];
      if (p > bestPower) {
        bestPower = p;
        bestTile = mt;
      }
    }
    if (bestTile >= 0) atk.push({ t, tile: bestTile, need, base: cur });
  }
  atk.sort((a, c) => a.need - c.need || c.base - a.base || a.t - c.t);
  for (const a of atk.slice(0, maxEach)) out.push({ kind: 'atk', tile: a.tile, target: a.t, note: `进攻·${a.tile}→${a.t}·need${a.need}` });

  // 发育
  const grow = myLinked
    .filter((t) => state.tiles[t].soldier!.strength === 1)
    .map((t) => {
      let empty = 0;
      for (const nb of neighborsOf(t, geo)) {
        const tt = state.tiles[nb];
        if (!tt.soldier && (tt.terrain === TERRAIN.PLAIN || tt.terrain === TERRAIN.CITY)) empty++;
      }
      return { t, empty };
    })
    .filter((g) => g.empty > 0)
    .sort((a, c) => c.empty - a.empty || a.t - c.t);
  for (const g of grow.slice(0, maxEach)) out.push({ kind: 'grow', tile: g.t, note: `发育·${g.t}` });

  // 清盘
  const cities: number[] = [];
  for (let t = 0; t < state.tiles.length; t++) {
    const s = state.tiles[t].soldier;
    if (s && s.owner !== seat && s.owner !== 0 && s.owner !== 255 && state.tiles[t].terrain === TERRAIN.CITY) cities.push(t);
  }
  if (cities.length > 0) {
    let bestT = -1;
    let bestKey = -Infinity;
    for (const mt of myLinked) {
      const s = state.tiles[mt].soldier!;
      let nearest = 999;
      for (const c of cities) nearest = Math.min(nearest, hexDistance(mt, c, geo));
      const key = s.strength * 2 - nearest;
      if (key > bestKey) {
        bestKey = key;
        bestT = mt;
      }
    }
    if (bestT >= 0) out.push({ kind: 'clear', tile: bestT, note: `清盘·${bestT}` });
  }
  return out;
}

export function planAddPointsV3(state: GameState, seat: number, opts?: AddPointV3Options): AddPointV3Result {
  const __t = tStart();
  try {
    return planAddPointsV3Impl(state, seat, opts);
  } finally {
    tEnd('planAddPointsV3', __t);
  }
}

function planAddPointsV3Impl(state: GameState, seat: number, opts?: AddPointV3Options): AddPointV3Result {
  v3CallCount++;
  const force = state.forces.find((f) => f.seat === seat);
  const points = force?.points ?? 0;
  const w = opts?.w ?? DEFAULT_STRUCT_WEIGHTS;
  const kappa = opts?.kappa ?? 0.0119;
  const kappaGrow = opts?.kappaGrow ?? 2.642;
  const lambda = (opts?.lambdaAt ?? defaultLambda)(state.turn);
  const scoreMode = opts?.scoreMode ?? 'surplus';
  const hurdle = opts?.pointHurdle ?? 0.014;
  const useLookahead = opts?.growthLookahead ?? true;
  const maxRounds = opts?.maxRounds ?? 2;
  const topFull = opts?.topForFullScore ?? 3;
  const empty: AddPointV3Result = { intents: [], chosen: 'none', candidates: [], lambda, kappa, rounds: 0 };
  if (points <= 0 || state.phase !== 'ADD_POINT') return empty;

  const oppSeat = state.forces.filter((f) => f.alive).map((f) => f.seat).find((s) => s !== seat) ?? seat;
  const antiPhi = (s: GameState): number => 0.5 * (phiValue({ state: s, seat }) - phiValue({ state: s, seat: oppSeat }));

  const field0 = threatField(state, { seat });
  const net0 = structScore(state, field0, w, seat).net;

  const candidates: AddPointCandidate[] = [];
  const alloc: Array<{ tile: number; amount: number }> = [];
  let cur = state;
  let remaining = points;
  let rounds = 0;
  let chosen = '存点';

  while (remaining > 0 && rounds < maxRounds) {
    const pos = positionsOf(cur, seat, rounds === 0 ? field0 : threatField(cur, { seat }), 2);
    if (pos.length === 0) break;
    const phiCur = phiValue({ state: cur, seat });

    // ① 用 ΔΦ 全扫 (位置, x)
    interface Sweep {
      p: Position;
      x: number;
      s1: GameState;
      dPhi: number;
    }
    const sweep: Sweep[] = [];
    for (const p of pos) {
      for (let x = 1; x <= remaining; x++) {
        const s1 = applyPoints(cur, seat, p.tile, x);
        if (!s1) break; // 点数不足或被拒
        sweep.push({ p, x, s1, dPhi: phiValue({ state: s1, seat }) - phiCur });
      }
    }
    if (sweep.length === 0) break;
    sweep.sort((a, b) => b.dPhi - a.dPhi || a.x - b.x);
    const top = sweep.slice(0, topFull);

    // ② 只对 ΔΦ 前几名算 net/grow 与最终分
    let best: AddPointCandidate | null = null;
    let bestAlloc: Array<{ tile: number; amount: number }> | null = null;
    for (const s of top) {
      const dNet = structScore(s.s1, threatField(s.s1, { seat }), w, seat).net - net0;
      let dGrow = 0;
      if (useLookahead && s.p.kind === 'grow') {
        const sp = spreadForward(s.s1, seat, s.p.tile);
        if (sp) dGrow = antiPhi(sp) - antiPhi(s.s1);
      }
      const dGrowPos = Math.max(0, dGrow);
      const gain = s.dPhi + lambda * kappa * dNet + (1 - lambda) * kappaGrow * dGrowPos;
      const roi = s.x > 0 ? gain / s.x : hurdle;
      const score = scoreMode === 'absolute' ? gain : scoreMode === 'roi' ? roi : gain - hurdle * s.x;
      const cand: AddPointCandidate = {
        label: `${s.p.note}·x${s.x}`,
        alloc: [...alloc, { tile: s.p.tile, amount: s.x }],
        spend: points - remaining + s.x,
        dPhi: s.dPhi,
        dNet,
        dGrow,
        dGrowPos,
        roi,
        score,
      };
      candidates.push(cand);
      if (!best || cand.score > best.score + 1e-12) {
        best = cand;
        bestAlloc = [{ tile: s.p.tile, amount: s.x }];
      }
    }
    if (!best || !bestAlloc || best.score <= 0) break;

    // ③ 落子并进入下一轮
    const applied = applyPoints(cur, seat, bestAlloc[0].tile, bestAlloc[0].amount);
    if (!applied) break;
    cur = applied;
    alloc.push(bestAlloc[0]);
    remaining -= bestAlloc[0].amount;
    chosen = best.label;
    rounds++;
  }

  if (alloc.length === 0) {
    return { intents: [], chosen: '存点', candidates, lambda, kappa, rounds };
  }
  const intents: PlayerIntent[] = alloc.map((a) => ({ intentType: 'ADD_POINT', coordinate: a.tile, amount: a.amount }));
  return { intents, chosen, candidates, lambda, kappa, rounds };
}
