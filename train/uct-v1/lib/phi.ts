// phi.ts — Φ 势函数（`train/v2/env/reward.py` 的 TS 移植；用于替代 E_ape）
//
//   Φ = D_r' + κ·ln((C_opp+1)/(C_me+1))
//   D_r' = clamp(±d_clip, ln(q_me/q_opp) + H·(d(m̂_me) − d(m̂_opp)) − 0.5·d(m̂_opp))
//
// 与 v2 的对应关系（逐项）：
//   totals/c_room/frontier/m̂/horizon/weights/w1_pi/lam/d_/d_prime/clear_gap/phi
// 口径差异（已确认，非疏漏）：
//   1. φ̂ 固定 0.8（用户指定）。v2 冷启动是 0.5、训练期由 86 维预测器给出；本实现把
//      φ̂ 作为可注入常量，默认 0.8 ⇒ m̂ = clamp(φ̂,0,1)·c_room（frontier==0 ⇒ 0）。
//   2. C_r 只算 clear_gap 需要的量：A_c = max_s max(0, strength_s − O_any[s][c] + bonus_s)。
//      不构建整张 Th、不算 O_exp（v2 里 Th 的其余用途是观测/候选，训练不需要）。
//
// ===== 预计算（性能关键） =====
// ① 每张图一次：邻接表 `adj`、据点格 `cityTiles`、地形属性 `passable/ocean`（纯静态）。
// ② 每个局面一次（WeakMap 按状态对象缓存）：totals(S,L,P,N)、frontier、c_room、m̂、KillCost。
//    MCTS 里同一个节点的局面对象会被反复评估（每次模拟都走同一条路径），所以缓存命中率很高。
// ③ O_any 距离矩阵按 `city_sig` 缓存（据点归属不变即复用）：v2 的 §3.3.1 同口径。
// ④ 权重 (c,w,μ)、w1_pi、d() 都在每次求值内联展开，只走 ~10 次 sqrt/log。
import { TERRAIN, isFullBreak, neighborsOf } from '@dl/shared';
import type { GameState, TileState } from '@dl/shared';
import { tStart, tEnd } from './perf.js';

const CITY = TERRAIN.CITY;
const OCEAN = TERRAIN.OCEAN;
/** q 的数值下界（v2 `_Q_FLOOR`） */
const Q_FLOOR = 1e-9;
/** C_r 的下界（v2 `_C_FLOOR`） */
const C_FLOOR = 0.0;

export interface PhiConfig {
  /** 视界（回合数），v2 `DrConfig.t_bar` */
  tBar: number;
  /** D_r' 裁剪幅度，v2 `DrConfig.d_clip` */
  dClip: number;
  /** m̂ ≤ m_eps 走极限口径，v2 `DrConfig.m_eps` */
  mEps: number;
  /** 清盘项权重，v2 `DrConfig.kappa` */
  kappa: number;
  /** φ̂（预测器输出的达成率）；用户指定固定 0.8 */
  phiHat: number;
  /**
   * 清盘项系数（2026-12-14 标定）：`Φ = D_r' + cScale·ln((C_opp+1)/(C_me+1))`。
   * 按加点阶段的逐点增量标定 `std(ΔD_r')/std(Δclear)` ⇒ 0.0814（原 κ=1 把清盘项放大了约 12 倍）。
   * 与 v2 对拍时必须设回 1（黄金向量的 κ=1）。
   */
  cScale: number;
  /**
   * 清盘项是否随回合爬坡（默认 true）：`cScaleAt(turn) = cScale · clamp(0.01·turn², 0, 1)`。
   * turn=3 → 0.09、turn=5 → 0.25、turn≥10 → 1.0。与 v2 对拍时设 false（恒为 cScale）。
   */
  cRamp: boolean;
}

export const DEFAULT_PHI_CONFIG: PhiConfig = {
  tBar: 20.0,
  dClip: 20.0,
  mEps: 1e-6,
  kappa: 1.0,
  phiHat: 0.8,
  cScale: 0.0814,
  cRamp: true,
};


/** 清盘项系数：随回合爬坡（0.01·turn²，截到 [0,1]）或恒定 */
export function cScaleAt(cfg: PhiConfig, turn: number): number {
  if (!cfg.cRamp) return cfg.cScale;
  const r = 0.01 * turn * turn;
  return cfg.cScale * (r < 0 ? 0 : r > 1 ? 1 : r);
}

let currentConfig: PhiConfig = { ...DEFAULT_PHI_CONFIG };

/** 注入 Φ 参数（缺省 = v2 默认值 + φ̂=0.8）；清空全部派生缓存 */
export function setPhiConfig(partial: Partial<PhiConfig>): void {
  currentConfig = { ...currentConfig, ...partial };
  geoCache.clear();
  oCache.clear();
}

export function getPhiConfig(): PhiConfig {
  return { ...currentConfig };
}

// ---------------------------------------------------------------------------
// 基础标量函数（与 v2 逐式对应）
// ---------------------------------------------------------------------------

/** λ(m) = 1 + (√(m²+4m) − m)/2 */
export function lam(m: number): number {
  return 1.0 + (Math.sqrt(m * m + 4.0 * m) - m) / 2.0;
}
/** w₁(λ) = (2−λ)/(λ−1) */
function w1Of(lam_: number): number {
  return (2.0 - lam_) / (lam_ - 1.0);
}
/** w₀(λ) = (1+λ−λ²)/(λ−1) */
function w0Of(lam_: number): number {
  return (1.0 + lam_ - lam_ * lam_) / (lam_ - 1.0);
}
/** d(m) = ln λ(m) */
export function dOf(m: number): number {
  return Math.log(lam(m));
}
/** m clamp 到 [0,1]；非有限值视为 0（v2 `clamp_m`） */
export function clampM(m: number): number {
  if (!Number.isFinite(m)) return 0;
  return Math.min(1, Math.max(0, m));
}
/** (H, H_left)：half = ⌊t/2⌋；H = max(0, t̄−half−2)，H_left = max(1, t̄−half−1) */
export function horizonOf(t: number, tBar: number): { h: number; hLeft: number } {
  const half = Math.floor(t / 2);
  return { h: Math.max(0, tBar - half - 2), hLeft: Math.max(1, tBar - half - 1) };
}
/** (c, w, μ)：分别乘在 S / L / P 上（v2 `weights`） */
function weightsOf(m: number, psi: number, t: number, cfg: PhiConfig): [number, number, number] {
  const mc = clampM(m);
  const { hLeft } = horizonOf(t, cfg.tBar);
  if (mc <= cfg.mEps) return [1.0, hLeft, 1.0];
  const l = lam(mc);
  if (psi === 0) return [l, Math.min(w0Of(l), hLeft), 1.0];
  if (psi === 1) return [1.0, Math.min(w1Of(l), hLeft), 1.0];
  if (psi === 2) return [1.0, Math.min(w1Of(l), hLeft), 1.0 / l];
  throw new Error(`psi 未定义：${psi}（只允许 0/1/2）`);
}
/** w1_pi(m)：极限口径退回 H_left（v2 `w1_pi`） */
function w1Pi(m: number, t: number, cfg: PhiConfig): number {
  const mc = clampM(m);
  if (mc <= cfg.mEps) return horizonOf(t, cfg.tBar).hLeft;
  return w1Of(lam(mc));
}
/** m̂ = clamp(φ̂,0,1)·c_room；frontier==0 ⇒ 0（v2 `predictor.m_hat`） */
export function mHatOf(phiHat: number, cRoom: number, frontier: number): number {
  if (frontier === 0) return 0;
  const p = Number.isFinite(phiHat) ? phiHat : 0.5;
  return Math.min(1, Math.max(0, p)) * cRoom;
}

// ---------------------------------------------------------------------------
// 座位/队伍工具
// ---------------------------------------------------------------------------

/** 座位序：全部座位升序排列的序号（v2 `seat_rank`） */
export function seatRank(state: GameState, seat: number): number {
  const seats = state.forces.map((f) => f.seat).sort((a, b) => a - b);
  return seats.indexOf(seat);
}
/** seatTurn t = 2·(turn−1) + seat_rank（v2 `seat_turn`） */
export function seatTurnOf(state: GameState, seat: number): number {
  return 2 * (state.turn - 1) + seatRank(state, seat);
}
/** 另一势力：优先另一存活 seat，其次任意其他 seat，只有自己时返回自身 */
export function otherSeatOf(state: GameState, seat: number): number {
  for (const f of state.forces) if (f.alive && f.seat !== seat) return f.seat;
  for (const f of state.forces) if (f.seat !== seat) return f.seat;
  return seat;
}
/** 中立兵（野生 0 / 阻挡 255）不属于任何队伍 */
function isNeutral(owner: number): boolean {
  return owner === 0 || owner === 255;
}
/** 同队判定（v2 `same_team`：中立兵与任何人都不算同队） */
export function sameTeam(state: GameState, a: number, b: number): boolean {
  if (isNeutral(a) || isNeutral(b)) return false;
  const fa = state.forces.find((f) => f.seat === a);
  const fb = state.forces.find((f) => f.seat === b);
  return !!fa && !!fb && fa.team === fb.team;
}

// ---------------------------------------------------------------------------
// ① 静态几何（按图缓存）
// ---------------------------------------------------------------------------

interface Geo {
  n: number;
  adj: number[][];
  cityTiles: number[];
  passable: Uint8Array;
  ocean: Uint8Array;
}

const geoCache = new Map<string, Geo>();

function geoKey(state: GameState): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < state.tiles.length; i++) {
    h ^= state.tiles[i].terrain;
    h = Math.imul(h, 0x01000193);
  }
  return `${state.rows}x${state.columns}${state.cylindrical ? 'c' : 'p'}:${state.tiles.length}:${(h >>> 0).toString(16)}`;
}

function getGeo(state: GameState): Geo {
  const key = geoKey(state);
  let geo = geoCache.get(key);
  if (geo) return geo;
  const n = state.tiles.length;
  const adj: number[][] = new Array(n);
  const passable = new Uint8Array(n);
  const ocean = new Uint8Array(n);
  const cityTiles: number[] = [];
  const bg = { rows: state.rows, columns: state.columns, cylindrical: state.cylindrical };
  for (let i = 0; i < n; i++) {
    adj[i] = neighborsOf(i, bg);
    const terrain = state.tiles[i].terrain;
    passable[i] = isFullBreak(terrain) ? 0 : 1;
    ocean[i] = terrain === OCEAN ? 1 : 0;
    if (terrain === CITY) cityTiles.push(i);
  }
  geo = { n, adj, cityTiles, passable, ocean };
  geoCache.set(key, geo);
  return geo;
}

// ---------------------------------------------------------------------------
// ③ O_any 距离矩阵（按 city_sig 缓存）
// ---------------------------------------------------------------------------

interface OEntry {
  o: Int16Array;
  used: number;
}
const oCache = new Map<string, OEntry>();
const O_CACHE_MAX = 64;

/** 据点占据签名（v2 `city_sig`）：地形静态，故只需 (据点下标, 驻军归属) */
function citySig(state: GameState, geo: Geo): string {
  let s = '';
  for (const c of geo.cityTiles) {
    const so = state.tiles[c].soldier;
    s += `${c}:${so ? so.owner : -1},`;
  }
  return s;
}

/** passable 掩码 + contact 掩码（v2 `build_masks`；O_any 只用 passable，contact 只服务 O_exp） */
function computeOAny(state: GameState, seat: number, geo: Geo): Int16Array {
  const { n, adj, passable } = geo;
  const o = new Int16Array(n * n).fill(-1);
  const dist = new Int16Array(n);
  const queue = new Int32Array(n);
  for (let s = 0; s < n; s++) {
    if (!passable[s]) continue; // 不可通行起点：整行 −1
    dist.fill(-1);
    dist[s] = 0;
    let head = 0;
    let tail = 0;
    queue[tail++] = s;
    while (head < tail) {
      const u = queue[head++];
      const du = dist[u] + 1;
      const au = adj[u];
      for (let k = 0; k < au.length; k++) {
        const v = au[k];
        if (passable[v] && dist[v] === -1) {
          dist[v] = du;
          queue[tail++] = v;
        }
      }
    }
    o.set(dist, s * n);
  }
  return o;
}

function getOAny(state: GameState, seat: number, geo: Geo): Int16Array {
  const key = `${seat}|${citySig(state, geo)}`;
  const hit = oCache.get(key);
  if (hit) {
    hit.used++;
    return hit.o;
  }
  const o = computeOAny(state, seat, geo);
  if (oCache.size >= O_CACHE_MAX) {
    // 简单淘汰：清掉引用计数最低的一半
    const entries = [...oCache.entries()].sort((a, b) => a[1].used - b[1].used);
    for (let i = 0; i < entries.length / 2; i++) oCache.delete(entries[i][0]);
  }
  oCache.set(key, { o, used: 1 });
  return o;
}

// ---------------------------------------------------------------------------
// ② 每局面派生量（按状态对象缓存）
// ---------------------------------------------------------------------------

export interface SideTotals {
  S: number;
  L: number;
  P: number;
  N: number;
}

export interface KillCost {
  /** C_me 我的进攻缺口：Σ over 敌据点有兵 max(0, 敌驻军 − 我的投送力)；越小越好（越接近打穿） */
  attackGap: number;
  /** D_me 我的暴露：Σ over 我据点有兵 max(0, 敌投送力 − 我驻军)；越小越好（越安全） */
  exposure: number;
}

export interface PhiSnapshot {
  state: GameState;
  frontier: number;
  totals: Map<number, SideTotals>;
  cRoom: Map<number, number>;
  mHat: Map<number, number>;
  /** key = 视角座位；value = {attackGap: 我的进攻缺口, exposure: 我的暴露} */
  killCost: Map<number, KillCost>;
}

const snapCache = new WeakMap<GameState, PhiSnapshot>();

/** v2 `features.totals`：S=兵力和，L=连兵数，P=点数（按 seat 查），N=CITY 格数 */
function totalsOf(state: GameState, seat: number): SideTotals {
  let S = 0;
  let L = 0;
  let N = 0;
  for (let i = 0; i < state.tiles.length; i++) {
    const t = state.tiles[i];
    const so = t.soldier;
    if (!so || so.owner !== seat) continue;
    S += so.strength;
    if (so.isLinked) L++;
    if (t.terrain === CITY) N++;
  }
  const f = state.forces.find((x) => x.seat === seat);
  return { S, L, P: f ? f.points : 0, N };
}

/** v2 `features.c_room_of`：min(1, frontier / max(1, S−L)) */
function cRoomOf(frontier: number, t: SideTotals): number {
  return Math.min(1.0, frontier / Math.max(1, t.S - t.L));
}

/** v2 `reward.clear_gap`：防守方每个「有兵的据点」的缺口 max(0, G_c − A_c) */
/**
 * 攻方对 `defender` 全部有兵据点的**缺口**：
 *   surplus = Σ max(0, 驻军兵力 − 攻方投送力)   （攻方还差多少才能打穿）
 *   deficit = Σ max(0, 攻方投送力 − 驻军兵力)   （攻方已经能打穿多少）
 * 对每个据点两者恰有一项为正（或都为 0）。
 */
function cityGap(
  state: GameState,
  attacker: number,
  defender: number,
  oAtt: Int16Array,
  geo: Geo,
): { surplus: number; deficit: number } {
  const { n, cityTiles } = geo;
  let surplus = 0;
  let deficit = 0;
  for (let ci = 0; ci < cityTiles.length; ci++) {
    const c = cityTiles[ci];
    const tile = state.tiles[c];
    const so = tile.soldier;
    if (!so || so.owner !== defender) continue;
    let a = 0; // Th 的非士兵行恒 0 ⇒ max 从 0 起
    for (let s = 0; s < n; s++) {
      const ts = state.tiles[s].soldier;
      if (!ts || ts.owner !== attacker) continue;
      const d = oAtt[s * n + c];
      if (d < 0) continue;
      const th = ts.strength - d + (ts.isLinked ? 0 : 1);
      if (th > a) a = th;
    }
    const g = so.strength;
    if (g > a) surplus += g - a;
    else deficit += a - g;
  }
  return { surplus, deficit };
}

/** 取（或建）局面的 Φ 派生量；同一状态对象只算一次 */
export function snapshotOf(state: GameState): PhiSnapshot {
  const hit = snapCache.get(state);
  if (hit) return hit;
  const geo = getGeo(state);
  let frontier = 0;
  for (let i = 0; i < state.tiles.length; i++) if (!state.tiles[i].soldier) frontier++;
  const totals = new Map<number, SideTotals>();
  const cRoom = new Map<number, number>();
  const mHat = new Map<number, number>();
  for (const f of state.forces) {
    const t = totalsOf(state, f.seat);
    totals.set(f.seat, t);
    const cr = cRoomOf(frontier, t);
    cRoom.set(f.seat, cr);
    // m 恒为 φ̂（c_room/frontier 仅留作诊断，不进入 Φ）
    mHat.set(f.seat, clampM(currentConfig.phiHat));
  }
  // 两个缺口（都"越小越好"）：进攻缺口 + 暴露
  const killCost = new Map<number, KillCost>();
  const seats = state.forces.map((f) => f.seat);
  for (const seat of seats) {
    const opp = otherSeatOf(state, seat);
    if (opp === seat) continue;
    const mineAttack = cityGap(state, seat, opp, getOAny(state, seat, geo), geo);
    const theirAttack = cityGap(state, opp, seat, getOAny(state, opp, geo), geo);
    killCost.set(seat, { attackGap: mineAttack.surplus, exposure: theirAttack.deficit });
  }
  const snap: PhiSnapshot = { state, frontier, totals, cRoom, mHat, killCost };
  snapCache.set(state, snap);
  return snap;
}

/** 该局面相对基线局面的扰动 δ（v2 `measure_delta`，只取负部；δP≡0） */
export interface Delta {
  dS: number;
  dL: number;
}
export function deltaOf(now: SideTotals, base: SideTotals): Delta {
  return { dS: Math.min(0, now.S - base.S), dL: Math.min(0, now.L - base.L) };
}

// ---------------------------------------------------------------------------
// 求值
// ---------------------------------------------------------------------------

export interface PhiInput {
  state: GameState;
  /** 视角座位（Φ 的 me） */
  seat: number;
  /** seatTurn；缺省按 state 现算 */
  t?: number;
  /** 帧型 ψ（v1 MCTS 的节点都在 ACTION 起点 ⇒ 0） */
  psi?: number;
  /** 回合基线局面（给 δ）：缺省 = 无扰动 */
  base?: GameState;
  cfg?: PhiConfig;
}

/** v2 `d_prime`：D_r' 主体 */
function dPrimeOf(
  snap: PhiSnapshot,
  seat: number,
  opp: number,
  deltaMe: Delta,
  deltaOpp: Delta,
  /** 我的帧 ψ（行动方按进度推进；非行动方恒 2） */
  psiMe: number,
  /** 我的回合序号 */
  tMe: number,
  /** 对手的帧 ψ（同上规则，行动方是它时才被推进） */
  psiOpp: number,
  /** 对手的回合序号（它上一次行动的那一轮） */
  tOpp: number,
  cfg: PhiConfig,
): number {
  const mMe = clampM(snap.mHat.get(seat) ?? 0);
  const mOpp = clampM(snap.mHat.get(opp) ?? 0);
  const totMe = snap.totals.get(seat)!;
  const totOpp = snap.totals.get(opp)!;

  const [cMe, wMe, muMe] = weightsOf(mMe, psiMe, tMe, cfg);
  const [cOpp, wOpp, muOpp] = weightsOf(mOpp, psiOpp, tOpp, cfg);

  const sMeU = totMe.S - deltaMe.dS;
  const lMeU = totMe.L - deltaMe.dL;
  const sOppU = totOpp.S - deltaOpp.dS;
  const lOppU = totOpp.L - deltaOpp.dL;

  let qMe = cMe * sMeU + wMe * lMeU + muMe * totMe.P;
  let qOpp = cOpp * sOppU + wOpp * lOppU + muOpp * totOpp.P;

  qMe += deltaMe.dS + w1Pi(mMe, tMe, cfg) * deltaMe.dL;
  qOpp += deltaOpp.dS + w1Pi(mOpp, tOpp, cfg) * deltaOpp.dL;

  qMe = Math.max(qMe, Q_FLOOR);
  qOpp = Math.max(qOpp, Q_FLOOR);

  const lnRatio = Math.log(qMe / qOpp);
  const { h } = horizonOf(tMe, cfg.tBar);
  const dMe = dOf(mMe);
  const dOpp = dOf(mOpp);
  // m 恒为 φ̂ ⇒ dMe === dOpp，growth 恒 0（v2 的成长项已删除）
  const growth = 0;
  const date = -0.5 * dOpp;
  const v = lnRatio + growth + date;
  return Math.max(-cfg.dClip, Math.min(cfg.dClip, v));
}

/**
 * Φ(state, 视角 seat)：`D_r' + κ·ln((C_opp+1)/(C_me+1))`。
 * 传 `base` 时把「本回合相对基线的损伤 δ」计入 D_r'（v2 的帧差口径）。
 */
export function phiValue(input: PhiInput): number {
  const __t = tStart();
  try {
    return phiValueImpl(input);
  } finally {
    tEnd('phiValue', __t);
  }
}

function phiValueImpl(input: PhiInput): number {
  const cfg = input.cfg ?? currentConfig;
  const { state, seat } = input;
  const snap = snapshotOf(state);
  const opp = otherSeatOf(state, seat);
  let deltaMe: Delta = { dS: 0, dL: 0 };
  let deltaOpp: Delta = { dS: 0, dL: 0 };
  if (input.base) {
    const baseSnap = snapshotOf(input.base);
    deltaMe = deltaOf(snap.totals.get(seat)!, baseSnap.totals.get(seat)!);
    deltaOpp = deltaOf(snap.totals.get(opp)!, baseSnap.totals.get(opp)!);
  }
  // 帧判定：只有**行动方**的 ψ 被推进（ACTION→1，ADD_POINT→2），另一侧恒 ψ=2；
  // 两种瞬态（初值 ψ=0 / 叶 ψ=1）由调用方显式传入。
  const actorIsMe = state.currentSeat === seat;
  const psiActor = input.psi ?? (state.phase === 'ACTION' ? 1 : 2);
  const psiMe = actorIsMe ? psiActor : 2;
  const psiOpp = actorIsMe ? 2 : psiActor;
  const tMe = input.t ?? seatTurnOf(state, seat);
  const tOpp = seatTurnOf(state, opp);
  const dPrime = dPrimeOf(snap, seat, opp, deltaMe, deltaOpp, psiMe, tMe, psiOpp, tOpp, cfg);
  const kc = snap.killCost.get(seat) ?? { attackGap: 0, exposure: 0 };
  // 两个缺口都"越小越好"：Φ_C = −cScale·[ln(1+C_me) + ln(1+D_me)]
  const clear =
    -cScaleAt(cfg, state.turn) *
    (Math.log1p(Math.max(kc.attackGap, C_FLOOR)) + Math.log1p(Math.max(kc.exposure, C_FLOOR)));
  return dPrime + clear;
}

/**
 * ΔΦ = Φ(state, seat) − Φ(turnStart, seat)：E_ape 的直接替代物
 * （与 v2 `execute_cut` 的 `gain = Φ(方案执行完) − Φ(宏发生前)` 同口径）。
 */
export function deltaPhi(state: GameState, turnStart: GameState, seat: number, cfg?: PhiConfig): number {
  return (
    phiValue({ state, seat, base: turnStart, cfg }) -
    phiValue({ state: turnStart, seat, cfg })
  );
}

/** 诊断用：把 Φ 拆成 (D_r', ln 清盘比, C_me, C_opp) */
export function phiParts(
  state: GameState,
  seat: number,
  base?: GameState,
  cfg: PhiConfig = currentConfig,
): { dPrime: number; clear: number; attackGap: number; exposure: number; phi: number } {
  const snap = snapshotOf(state);
  const opp = otherSeatOf(state, seat);
  let deltaMe: Delta = { dS: 0, dL: 0 };
  let deltaOpp: Delta = { dS: 0, dL: 0 };
  if (base) {
    const baseSnap = snapshotOf(base);
    deltaMe = deltaOf(snap.totals.get(seat)!, baseSnap.totals.get(seat)!);
    deltaOpp = deltaOf(snap.totals.get(opp)!, baseSnap.totals.get(opp)!);
  }
  const actorIsMe = state.currentSeat === seat;
  const psiActor = state.phase === 'ACTION' ? 1 : 2;
  const psiMe = actorIsMe ? psiActor : 2;
  const psiOpp = actorIsMe ? 2 : psiActor;
  const tMe = seatTurnOf(state, seat);
  const tOpp = seatTurnOf(state, opp);
  const dPrime = dPrimeOf(snap, seat, opp, deltaMe, deltaOpp, psiMe, tMe, psiOpp, tOpp, cfg);
  const kc = snap.killCost.get(seat) ?? { attackGap: 0, exposure: 0 };
  const clear =
    -cScaleAt(cfg, state.turn) *
    (Math.log1p(Math.max(kc.attackGap, C_FLOOR)) + Math.log1p(Math.max(kc.exposure, C_FLOOR)));
  return { dPrime, clear, attackGap: kc.attackGap, exposure: kc.exposure, phi: dPrime + clear };
}

/** 清空派生缓存（换图/换参数时调用；一般不需要） */
export function resetPhiCaches(): void {
  geoCache.clear();
  oCache.clear();
}
