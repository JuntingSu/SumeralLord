// tensorizer.ts — il-ppo 观测张量化（il-ppo 输入通道.md 落地）
//
// 输入：静止局面 + 已算好的连兵网络/结构距离 + 历史事件 + 前动作 + 候选动作
// 输出：定长量化特征数组（各通道维度与 format.ts 一一对应），Python 端 uint8/255 反量化。
// 移动力 BFS 精确模拟 reducer 移动规则（§3.3 / §8.1.1）：预算步数 = 连兵 s-1 / 断兵 s（断兵末步失活），
// 海洋-进入失活 / 据点接触失活 同 applyInactiveJudgment。
import type { BoardGeometry, GameState, PlayerIntent } from '@dl/shared';
import {
  neighborsOf,
  isFullBreak,
  isStrongholdTerrain,
  TERRAIN,
  TERRAIN_PROPS,
  isNeutralOwner,
  listAiActions,
} from '@dl/shared';
import type { GameEvent } from '@dl/shared';
import type { StructureInfo } from './structure.js';
import type { Network } from './networks.js';
import {
  PAD_ROWS,
  PAD_COLS,
  PAD_TILES,
  SCALAR_DIM,
  FORCE_CAP,
  FORCE_DIM,
  NET_CAP,
  NET_FEATURES,
  SPATIAL_CHANNELS,
  EVENT_CAP,
  EVENT_DIM,
  PREV_DIM,
  CAND_CAP,
  CAND_DIM,
  EVENT_KINDS,
  AMOUNT_BINS,
  normStrength,
  normTile,
  normDist,
  normPoints,
  normCounter,
  normTurn,
  normSeat,
  normCount,
  normTerrain,
  q,
} from './format.js';

export interface Candidate {
  kind: 'MOVE' | 'ATTACK' | 'ADD_POINT';
  from: number;
  to: number; // 加点阶段 = coordinate
}

/** 观测结果（已量化 uint8 / int16 meta） */
export interface QuantizedObs {
  scalar: Uint8Array; // SCALAR_DIM
  force: Uint8Array; // FORCE_CAP×FORCE_DIM
  net: Uint8Array; // NET_CAP×NET_FEATURES
  spatial: Uint8Array; // SPATIAL_CHANNELS×PAD_TILES
  events: Uint8Array; // EVENT_CAP×EVENT_DIM
  prev: Uint8Array; // PREV_DIM
  cand: Uint8Array; // CAND_CAP×CAND_DIM
  candCount: number; // 实际候选数（≤CAND_CAP）
}

export interface TensorizerInput {
  state: GameState;
  geo: BoardGeometry;
  structure: StructureInfo;
  /** 每 tile 邻居表（预计算缓存；缺省时内部按需 neighborsOf） */
  neighbors?: readonly (readonly number[])[];
  networks: Network[];
  /** 最近事件（最新在前，长度 ≤ EVENT_CAP） */
  events: GameEvent[];
  /** 前动作（锚势力上一个意图；null = 无） */
  prevIntent: PlayerIntent | null;
  /** 候选动作（已按标签优先排序、截断到 CAND_CAP） */
  candidates: Candidate[];
  /** 本回合锚势力已执行意图数 */
  turnIntents: number;
}

// ---------- 移动力 BFS ----------

/** 队伍判定（§5，与 reducer 同语义）：中立兵不与任何势力同队 */
function sameTeam(state: GameState, a: number, b: number): boolean {
  if (isNeutralOwner(a) || isNeutralOwner(b)) return false;
  const fa = state.forces.find((f) => f.seat === a);
  const fb = state.forces.find((f) => f.seat === b);
  return !!fa && !!fb && fa.team === fb.team;
}

/** 一兵可达范围（模拟 reducer 移动规则）。assumeMovement=true 表示视为已获移动力（威胁/评估用）；
 *  strengthOverride 可指定兵力（威胁平面"到达时兵力"与奖励侧"加点前可达"计算用）。 */
export function moveRange(
  state: GameState,
  geo: BoardGeometry,
  from: number,
  assumeMovement = false,
  neighbors?: readonly (readonly number[])[],
  strengthOverride?: number,
): number[] | null {
  const s = state.tiles[from].soldier;
  if (!s) return null;
  const movable =
    assumeMovement ? !(s.isLinked && s.strength === 1) : s.hasMovement && !(s.isLinked && s.strength === 1);
  if (!movable) return null;
  const str = strengthOverride ?? s.strength;
  // 预算步数：连兵 s-1（末兵 1 停）；断兵 s（末步失活）；断兵 1 特例 = 1
  const budget = s.isLinked ? str - 1 : str;
  if (budget <= 0) return null;

  const reach = new Set<number>();
  const best = new Map<number, number>(); // tile → 剩余步数（决定是否继续扩展）
  const queue: Array<{ tile: number; left: number; fromTerrain: number }> = [
    { tile: from, left: budget, fromTerrain: state.tiles[from].terrain },
  ];
  let head = 0;
  while (head < queue.length) {
    const cur = queue[head++];
    const nbs = neighbors ? neighbors[cur.tile] : neighborsOf(cur.tile, geo);
    for (const nb of nbs) {
      const t = state.tiles[nb].terrain;
      if (isFullBreak(t)) continue;
      const occ = state.tiles[nb].soldier;
      if (occ && sameTeam(state, s.owner, occ.owner)) continue; // 同队不可进
      reach.add(nb);
      const left = cur.left - 1;
      const prev = best.get(nb) ?? -1;
      if (left <= prev) continue; // 无更多扩展价值
      best.set(nb, left);
      // 失活判定（§3.3，与 applyInactiveJudgment 一致）：到达后不再扩展
      let inactive = false;
      if (TERRAIN_PROPS[t]?.oceanEnterInactive && cur.fromTerrain === TERRAIN.OCEAN) inactive = true;
      if (!inactive) {
        const nnbs = neighbors ? neighbors[nb] : neighborsOf(nb, geo);
        for (const nn of nnbs) {
          const tt = state.tiles[nn].terrain;
          if (!TERRAIN_PROPS[tt]?.contactInactive) continue;
          const occ2 = state.tiles[nn].soldier;
          if (occ2 && !sameTeam(state, s.owner, occ2.owner)) {
            inactive = true;
            break;
          }
        }
      }
      if (!inactive && left > 0) queue.push({ tile: nb, left, fromTerrain: t });
    }
  }
  return [...reach];
}

// ---------- 候选枚举 ----------

/** 行动阶段候选 = 引擎 listAiActions；加点阶段候选 = 己方连兵列表 */
export function enumCandidates(state: GameState, geo: BoardGeometry): Candidate[] {
  if (state.phase === 'ACTION') {
    return listAiActions(state, state.currentSeat).map((a) => ({ kind: a.kind, from: a.from, to: a.to }));
  }
  if (state.phase === 'ADD_POINT') {
    const out: Candidate[] = [];
    for (let i = 0; i < state.tiles.length; i++) {
      const s = state.tiles[i].soldier;
      if (s && s.owner === state.currentSeat && s.isLinked) out.push({ kind: 'ADD_POINT', from: i, to: i });
    }
    return out;
  }
  return [];
}

/** 标签动作 → 候选索引；容忍 MOVE/ATTACK 转换（§8.1.1 第 5 条：目标有敌兵 MOVE 转进攻） */
export function matchCandidate(cands: Candidate[], intent: PlayerIntent): number {
  if (intent.intentType === 'MOVE' || intent.intentType === 'ATTACK') {
    // 精确匹配（kind 一致）
    const exact = cands.findIndex((c) => c.kind === intent.intentType && c.from === intent.from && c.to === intent.to);
    if (exact >= 0) return exact;
    // 模糊匹配：容忍 MOVE→ATTACK（目标有敌兵被 reducer 转进攻）
    return cands.findIndex((c) => c.from === intent.from && c.to === intent.to);
  }
  if (intent.intentType === 'ADD_POINT') {
    return cands.findIndex((c) => c.kind === 'ADD_POINT' && c.from === intent.coordinate);
  }
  return -1;
}

/** amount → bin 索引（{1,2,3,4,5,10,20,全部}）；剩余点数 ≤ amount 视为"全部" */
export function amountToBin(amount: number, pointsLeft: number): number {
  if (amount >= pointsLeft) return AMOUNT_BINS.length - 1; // 全部
  let bin = 0;
  for (let i = 0; i < AMOUNT_BINS.length - 1; i++) {
    if (amount === AMOUNT_BINS[i]) return i;
    if (amount > AMOUNT_BINS[i]) bin = i + 1;
  }
  return bin;
}

/** 标签优先排序：标签动作置前（IL 候选容量开大 + 标签优先，文档 §6） */
export function sortCandidatesLabelFirst(cands: Candidate[], intent: PlayerIntent): Candidate[] {
  const idx = matchCandidate(cands, intent);
  if (idx <= 0) return cands;
  const out = cands.slice();
  const [tag] = out.splice(idx, 1);
  out.unshift(tag);
  return out;
}

// ---------- 张量化 ----------

function padIndex(tile: number, columns: number): number {
  const r = Math.floor(tile / columns);
  const c = tile % columns;
  return r * PAD_COLS + c;
}

/** 势力相对化：2=锚自身 1=同队 0=敌对 3=中立/无 */
function teamRel(state: GameState, seat: number): number {
  const me = state.forces.find((f) => f.seat === state.currentSeat);
  const f = state.forces.find((x) => x.seat === seat);
  if (!f || !f.exists) return 3;
  if (seat === state.currentSeat) return 2;
  return me && me.team === f.team ? 1 : 0;
}

/**
 * 构建一帧量化观测。candidates 需已排序（标签优先）并截断到 CAND_CAP。
 * 返回观测 + 实际候选数 + 溢出计数（token 数/候选数/事件数超出容量的记录，进标量）。
 */
export function tensorize(input: TensorizerInput): { obs: QuantizedObs; overflow: { net: number; cand: number; event: number } } {
  const { state, geo, structure, neighbors, networks, events, prevIntent, candidates } = input;
  const seat = state.currentSeat;
  const nTiles = state.tiles.length;
  const me = state.forces.find((f) => f.seat === seat);
  const columns = state.columns;

  const scalar = new Uint8Array(SCALAR_DIM);
  const force = new Uint8Array(FORCE_CAP * FORCE_DIM);
  const net = new Uint8Array(NET_CAP * NET_FEATURES);
  const spatial = new Uint8Array(SPATIAL_CHANNELS * PAD_TILES);
  const eventsOut = new Uint8Array(EVENT_CAP * EVENT_DIM);
  const prev = new Uint8Array(PREV_DIM);
  const cand = new Uint8Array(CAND_CAP * CAND_DIM);

  // ---- 全局标量 ----
  const linkedCount = (s: number): number => {
    let c = 0;
    for (let i = 0; i < nTiles; i++) {
      const x = state.tiles[i].soldier;
      if (x && x.owner === s && x.isLinked) c++;
    }
    return c;
  };
  const strongholdCount = (s: number): number => {
    let c = 0;
    for (let i = 0; i < nTiles; i++) {
      const x = state.tiles[i].soldier;
      if (x && x.owner === s && isStrongholdTerrain(state.tiles[i].terrain)) c++;
    }
    return c;
  };
  const totalStrength = (s: number): number => {
    let c = 0;
    for (let i = 0; i < nTiles; i++) {
      const x = state.tiles[i].soldier;
      if (x && x.owner === s) c += x.strength;
    }
    return c;
  };
  const movableCount = (s: number): number => {
    let c = 0;
    for (let i = 0; i < nTiles; i++) {
      const x = state.tiles[i].soldier;
      if (x && x.owner === s && x.hasMovement && !(x.isLinked && x.strength === 1)) c++;
    }
    return c;
  };

  let o = 0;
  scalar[o++] = q(normTurn(state.turn));
  scalar[o++] = q(normSeat(state.currentSeat));
  scalar[o++] = q(state.phase === 'ACTION' ? 1 : 0);
  scalar[o++] = q(state.phase === 'ADD_POINT' ? 1 : 0);
  // 锚势力摘要
  scalar[o++] = q(normPoints(me?.points ?? 0));
  scalar[o++] = q(normCount(linkedCount(seat)));
  scalar[o++] = q(normCount(strongholdCount(seat)));
  scalar[o++] = q(normStrength(totalStrength(seat)));
  scalar[o++] = q(normCount(movableCount(seat)));
  scalar[o++] = q(normCount(candidates.length));
  // 敌势力摘要（按 seat 升序，最多 4 个；1v1 只有敌 1）
  let enemyIdx = 0;
  for (const f of state.forces) {
    if (!f.exists || f.seat === seat) continue;
    if (enemyIdx >= 4) break;
    const base = 10 + enemyIdx * 4;
    scalar[base] = q(normCount(strongholdCount(f.seat)));
    scalar[base + 1] = q(normStrength(totalStrength(f.seat)));
    scalar[base + 2] = q(normCount(linkedCount(f.seat)));
    scalar[base + 3] = q(normPoints(f.points));
    enemyIdx++;
  }
  // 溢出计数（FirstLight 设计）
  const overflowNet = Math.max(0, networks.length - NET_CAP);
  const overflowCand = Math.max(0, candidates.length - CAND_CAP);
  const overflowEvent = Math.max(0, events.length - EVENT_CAP);
  scalar[26] = q(normCount(overflowNet));
  scalar[27] = q(normCount(overflowCand));
  scalar[28] = q(normCount(overflowEvent));
  scalar[29] = q(normCount(input.turnIntents));
  scalar[30] = q(normCount(state.forces.filter((f) => f.exists && f.alive).length));
  scalar[31] = 0;

  // ---- 势力 token（按 seat 升序，容量 8） ----
  let fi = 0;
  for (const f of state.forces) {
    if (!f.exists || fi >= FORCE_CAP) continue;
    const base = fi * FORCE_DIM;
    force[base] = q(normSeat(f.seat));
    force[base + 1] = q(teamRel(state, f.seat) / 3);
    force[base + 2] = q(f.alive ? 1 : 0);
    force[base + 3] = q(normPoints(f.points));
    force[base + 4] = q(normCount(linkedCount(f.seat)));
    force[base + 5] = q(normCount(strongholdCount(f.seat)));
    force[base + 6] = q(normStrength(totalStrength(f.seat)));
    force[base + 7] = 255;
    fi++;
  }

  // ---- 连兵网络 token（容量 4） ----
  // 布局（2026-10-08 修订，NET_FEATURES=133）：基础 5（rel/成员/据点/中心坐标 r,c）+
  // 割集 16×4（割集兵坐标×3 + 残集兵数量，不足 3 点用 255 填充）+ 据点距离 64
  for (let ni = 0; ni < NET_CAP; ni++) {
    const base = ni * NET_FEATURES;
    if (ni >= networks.length) continue;
    const nw = networks[ni];
    const rel = teamRel(state, nw.owner);
    net[base] = q(rel / 3);
    net[base + 1] = q(normCount(nw.members.length));
    net[base + 2] = q(normCount(nw.strongholds.length));
    // 据点平均位置
    let sr = 0;
    let sc = 0;
    for (const sh of nw.strongholds) {
      sr += Math.floor(sh / columns);
      sc += sh % columns;
    }
    const k = Math.max(1, nw.strongholds.length);
    net[base + 3] = q((sr / k) / PAD_ROWS);
    net[base + 4] = q((sc / k) / PAD_COLS);
    // 割集列表 16×4（残集兵数量降序，前 16）
    for (let ci = 0; ci < 16; ci++) {
      const cut = nw.cutSets[ci];
      const cb = base + 5 + ci * 4;
      if (cut) {
        for (let ck = 0; ck < 3; ck++) {
          const tile = cut.removed[ck];
          net[cb + ck] = tile !== undefined ? q(normTile(tile)) : 255; // 255 = 无坐标（normTile 有效值域最大 254）
        }
        net[cb + 3] = q(normCount(cut.residual));
      } else {
        net[cb] = 255;
        net[cb + 1] = 255;
        net[cb + 2] = 255;
        net[cb + 3] = 0;
      }
    }
    // 据点距离列表 1×64（与 members 升序对齐）
    for (let di = 0; di < 64; di++) {
      const d = di < nw.strongDist.length ? nw.strongDist[di] : -1;
      net[base + 69 + di] = q(d < 0 ? 0 : normDist(d) + 0.5); // +0.5 区分"0 距离（据点）"与"不可达"
    }
  }

  // ---- 空间平面 ----
  // 威胁平面（敌兵可达）+ 可达性掩码（锚势力可达）—— 逐兵 BFS
  const threatTop3 = new Float32Array(PAD_TILES * 3); // 可达敌兵兵力 top3（降序）
  const threatCount = new Uint8Array(PAD_TILES);
  const reachMask = new Uint8Array(PAD_TILES);
  const threatBuffer: number[][] = new Array(PAD_TILES);
  for (let i = 0; i < PAD_TILES; i++) threatBuffer[i] = [];

  const addReach = (range: number[] | null, isEnemy: boolean, strength: number): void => {
    if (!range) return;
    for (const t of range) {
      const p = padIndex(t, columns);
      if (isEnemy) {
        const arr = threatBuffer[p];
        if (arr.length < 3) {
          arr.push(strength);
          arr.sort((a, b) => b - a);
        } else if (strength > arr[2]) {
          arr[2] = strength;
          arr.sort((a, b) => b - a);
        }
      } else {
        reachMask[p] = 255;
      }
    }
  };

  for (let i = 0; i < nTiles; i++) {
    const s = state.tiles[i].soldier;
    if (!s || s.owner === seat) continue;
    if (isNeutralOwner(s.owner)) continue; // 中立兵不构成威胁
    if (s.owner !== seat) {
      // 敌兵威胁：视为已获移动力（下回合潜在威胁）；到达时兵力 = max(1, 当前兵力 − 结构距离)（§3.4，2026-10-08 修订）
      const range = moveRange(state, geo, i, true, neighbors);
      if (!range) continue;
      for (const t of range) {
        const p = padIndex(t, columns);
        const d = Math.max(0, structure.dist[i]?.[t] ?? 0);
        const arrival = Math.max(1, s.strength - d);
        const arr = threatBuffer[p];
        if (arr.length < 3) {
          arr.push(arrival);
          arr.sort((a, b) => b - a);
        } else if (arrival > arr[2]) {
          arr[2] = arrival;
          arr.sort((a, b) => b - a);
        }
      }
    }
  }
  for (let i = 0; i < nTiles; i++) {
    const s = state.tiles[i].soldier;
    if (!s || s.owner !== seat) continue;
    addReach(moveRange(state, geo, i, false, neighbors), false, s.strength);
  }

  for (let t = 0; t < nTiles; t++) {
    const p = padIndex(t, columns);
    const terr = state.tiles[t].terrain;
    const sp = p; // 通道基址偏移由通道号×PAD_TILES 计算
    const base = (ch: number): number => ch * PAD_TILES + p;
    // 地形 one-hot（5）
    const terrOrder: number[] = [TERRAIN.PLAIN, TERRAIN.CITY, TERRAIN.OCEAN, TERRAIN.MOUNTAIN, TERRAIN.VOID];
    const terrIdx = terrOrder.indexOf(terr);
    if (terrIdx >= 0) spatial[base(terrIdx)] = 255;
    const s = state.tiles[t].soldier;
    if (s) {
      const isEnemy = s.owner !== seat;
      const rel = teamRel(state, s.owner);
      // 兵力
      spatial[base(5)] = q(normStrength(s.strength)) * (isEnemy ? 0 : 1); // 己方兵力（5）
      spatial[base(6)] = q(normStrength(s.strength)) * (isEnemy ? 1 : 0); // 敌方兵力（6）
      // 连断性
      spatial[base(7)] = q(s.isLinked ? 1 : 0);
      // 己方移动力
      spatial[base(8)] = q(s.owner === seat && s.hasMovement ? 1 : 0);
      // 反击
      spatial[base(9)] = q(normCounter(s.counter));
      // 归属（锚/同队/敌对/中立）
      if (rel === 2) spatial[base(10)] = 255;
      else if (rel === 1) spatial[base(11)] = 255;
      else if (rel === 0) spatial[base(12)] = 255;
      else spatial[base(13)] = 255;
    }
    // 威胁 top3（兵力归一化）
    const arr = threatBuffer[p];
    for (let ci = 0; ci < 3; ci++) {
      spatial[base(14 + ci)] = q(normStrength(arr[ci] ?? 0));
    }
    // 可达性掩码
    spatial[base(17)] = reachMask[p];
  }
  // padding 区（t >= nTiles）已全 0

  // ---- 事件（最新在前，容量 16） ----
  for (let ei = 0; ei < EVENT_CAP; ei++) {
    const ev = events[ei];
    if (!ev) continue;
    const base = ei * EVENT_DIM;
    const kindIdx = EVENT_KINDS.indexOf(ev.kind as (typeof EVENT_KINDS)[number]);
    if (kindIdx >= 0) eventsOut[base + kindIdx] = 255;
    // 统一字段
    const pos = 'tile' in ev ? (ev as { tile: number }).tile : undefined;
    eventsOut[base + 15] = q(normTile(pos ?? 0));
    const from = 'from' in ev ? (ev as { from: number }).from : 0;
    const to = 'to' in ev ? (ev as { to: number }).to : 0;
    eventsOut[base + 16] = q(normTile(from));
    eventsOut[base + 17] = q(normTile(to));
    if ('amount' in ev) eventsOut[base + 18] = q(normPoints((ev as { amount: number }).amount));
    if ('soldier' in ev) eventsOut[base + 19] = q(normStrength((ev as { soldier: { strength: number } }).soldier.strength));
    const evSeat = 'seat' in ev ? (ev as { seat: number }).seat : undefined;
    eventsOut[base + 20] = q(evSeat !== undefined ? teamRel(state, evSeat) / 3 : 0);
  }

  // ---- 前动作 ----
  if (prevIntent) {
    prev[0] = 255; // 有前动作
    if (prevIntent.intentType === 'MOVE') prev[1] = 255;
    else if (prevIntent.intentType === 'ATTACK') prev[2] = 255;
    else if (prevIntent.intentType === 'ADD_POINT') prev[3] = 255;
    else if (prevIntent.intentType === 'SWITCH_PHASE') prev[4] = 255;
    if ('from' in prevIntent) prev[5] = q(normTile(prevIntent.from));
    if ('to' in prevIntent) prev[6] = q(normTile(prevIntent.to));
    if ('coordinate' in prevIntent) prev[7] = q(normTile(prevIntent.coordinate));
    if ('amount' in prevIntent) prev[8] = q(normPoints(prevIntent.amount));
  }

  // ---- 候选动作（容量 CAND_CAP） ----
  for (let ci = 0; ci < Math.min(candidates.length, CAND_CAP); ci++) {
    const c = candidates[ci];
    const base = ci * CAND_DIM;
    cand[base] = q(c.kind === 'MOVE' ? 0 : c.kind === 'ATTACK' ? 0.5 : 1);
    cand[base + 1] = q(normTile(c.from));
    cand[base + 2] = q(normTile(c.to));
    const fromS = state.tiles[c.from].soldier;
    const toS = c.kind === 'ADD_POINT' ? state.tiles[c.to].soldier : state.tiles[c.to].soldier;
    cand[base + 3] = q(normStrength(fromS?.strength ?? 0));
    cand[base + 4] = q(normStrength(toS?.strength ?? 0));
    cand[base + 5] = q(normDist(structure.dist[c.from]?.[c.to] ?? 0));
    cand[base + 6] = q(isStrongholdTerrain(state.tiles[c.to].terrain) ? 1 : 0);
    cand[base + 7] = q(normTerrain(state.tiles[c.to].terrain));
    cand[base + 8] = q(fromS && !fromS.isLinked ? 1 : 0);
    cand[base + 9] = q(toS && toS.counter > 0 ? 1 : 0);
    cand[base + 10] = q(normPoints(me?.points ?? 0));
    cand[base + 11] = 255; // 有效标记（Python 端掩码用）
  }

  return {
    obs: { scalar, force, net, spatial, events: eventsOut, prev, cand, candCount: Math.min(candidates.length, CAND_CAP) },
    overflow: { net: overflowNet, cand: overflowCand, event: overflowEvent },
  };
}
