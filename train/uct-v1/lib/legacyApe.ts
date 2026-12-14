// legacyApe.ts — E_ape 的原样恢复（仅用于「先验」实验；主路径仍用 Φ）
//
// 2026-12-14：为对比「E_ape 先验 + UCT」与「Φ 先验 + UCT」，把被删除的 E_ape 逐行搬回。
// 这里的实现与 `D:\JuntingSu\train\mcts\lib\{eval,features,battlefield}.ts` 的原始版本一致：
//   APE_WEIGHTS（4 维权重）、apeFeatures（4 特征）、evalApe（加权和）、protectionCost（0-1 最短路）。
// **不要**在主决策路径（action.ts / turnplan.ts）引用本模块——那里用 `phi.ts` 的 ΔΦ。
import { TILE_OWNER, isStrongholdTerrain, neighborsOf } from '@dl/shared';
import type { GameState } from '@dl/shared';
import type { Board } from './board.js';
import { extractBoard, hexDistanceTo, isImpassableTerrain, otherSeat, strongholdTilesOf } from './board.js';
import { cutVertices, linkedSet, threatenedNeighborCount } from './battlefield.js';

/** E_ape 固定权重（4 维：兵力差净变化 / 可靠连兵差净变化 / 坏型数 / 威胁程度；§3.2） */
export const APE_WEIGHTS = {
  pre: [1.0, 1.0, 0, 5.0],
  late: [1.0, 1.0, -3.0, 0.3],
};

/** 中盘/残局阈值 T = ⌈log₂(地图长×地图宽/100)⌉ + 5（与 eval.ts 同式） */
function phaseThreshold(rows: number, columns: number): number {
  return Math.ceil(Math.log2((rows * columns) / 100)) + 5;
}

function isLatePhaseLocal(state: GameState): boolean {
  return state.turn >= phaseThreshold(state.rows, state.columns);
}

function totalStrength(b: Board, seat: number): number {
  let sum = 0;
  for (let i = 0; i < b.size; i++) if (b.owner[i] === seat) sum += b.strength[i];
  return sum;
}

function linkedCount(b: Board, seat: number): number {
  let n = 0;
  for (let i = 0; i < b.size; i++) if (b.owner[i] === seat && b.linked[i] === 1) n++;
  return n;
}

/** 有效连兵数：排除"周围有 ≥2 个威胁性敌兵"的我方连兵 */
function effectiveLinkedCount(b: Board, seat: number): number {
  let n = 0;
  for (const t of linkedSet(b, seat)) {
    if (threatenedNeighborCount(b, seat, t) < 2) n++;
  }
  return n;
}

/**
 * ④ 0-1 防护 BFS（E_ape 特征3 的衰减 x）：从坏型所在格出发到任一"敌方驻兵据点格"的最小总代价。
 * - 不可通过：我方连兵、阻挡兵、山地/虚空；
 * - 代价 +1：我方断兵、野生兵；
 * - 代价 0：空格、海洋、敌方兵（无视敌方所有兵；敌方驻兵据点格即目标）。
 * 返回 Infinity = 不可达。
 */
function protectionCost(b: Board, seat: number, fromTile: number): number {
  const dist = new Float64Array(b.size).fill(Infinity);
  dist[fromTile] = 0;
  const heapD: number[] = [];
  const heapT: number[] = [];
  const push = (d: number, tile: number): void => {
    heapD.push(d);
    heapT.push(tile);
    let i = heapD.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heapD[p] <= heapD[i]) break;
      [heapD[p], heapD[i]] = [heapD[i], heapD[p]];
      [heapT[p], heapT[i]] = [heapT[i], heapT[p]];
      i = p;
    }
  };
  const pop = (): [number, number] => {
    const d = heapD[0];
    const tile = heapT[0];
    const lastD = heapD.pop()!;
    const lastT = heapT.pop()!;
    if (heapD.length > 0) {
      heapD[0] = lastD;
      heapT[0] = lastT;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < heapD.length && heapD[l] < heapD[m]) m = l;
        if (r < heapD.length && heapD[r] < heapD[m]) m = r;
        if (m === i) break;
        [heapD[m], heapD[i]] = [heapD[i], heapD[m]];
        [heapT[m], heapT[i]] = [heapT[i], heapT[m]];
        i = m;
      }
    }
    return [d, tile];
  };
  push(0, fromTile);
  let best = Infinity;
  while (heapD.length > 0) {
    const [d, cur] = pop();
    if (d > dist[cur]) continue;
    if (cur !== fromTile && isStrongholdTerrain(b.terrain[cur]) && b.owner[cur] >= 1 && b.owner[cur] !== seat) {
      if (d < best) best = d;
      continue;
    }
    for (const nb of neighborsOf(cur, b.geo)) {
      if (isImpassableTerrain(b.terrain[nb])) continue;
      const o = b.owner[nb];
      if (o === seat && b.linked[nb] === 1) continue;
      if (o === TILE_OWNER.BLOCKER) continue;
      const cost = o === seat || o === TILE_OWNER.WILD ? 1 : 0;
      const nd = d + cost;
      if (nd < dist[nb]) {
        dist[nb] = nd;
        push(nd, nb);
      }
    }
  }
  return best;
}

/** E_ape 特征（行动阶段排序工具，权重固定）。双快照：(行动后局面 post, 行动阶段开始局面 start)。 */
export function apeFeatures(post: GameState, start: GameState, seat: number): number[] {
  const bPost = extractBoard(post);
  const bStart = extractBoard(start);
  const enemy = otherSeat(post, seat);

  const f1 =
    totalStrength(bPost, seat) -
    totalStrength(bPost, enemy) -
    (totalStrength(bStart, seat) - totalStrength(bStart, enemy));

  const myEffective = effectiveLinkedCount(bPost, seat);
  const f2 =
    myEffective -
    linkedCount(bPost, enemy) -
    (linkedCount(bStart, seat) - linkedCount(bStart, enemy));

  let f3 = 0;
  for (const cut of cutVertices(bPost, seat, { excludeThreatened: true })) {
    const x = protectionCost(bPost, seat, cut);
    const factor = x === Infinity ? 0 : Math.max(0, 1 - 0.2 * x);
    f3 += factor;
  }

  const strongholds = strongholdTilesOf(bPost, enemy);
  let f4 = 0;
  if (strongholds.length > 0) {
    const bigB = Math.max(bPost.geo.rows, bPost.geo.columns);
    let d = bigB;
    for (let t = 0; t < bPost.size; t++) {
      if (bPost.owner[t] !== seat) continue;
      for (const sp of strongholds) d = Math.min(d, hexDistanceTo(bPost, t, sp));
    }
    f4 = 2 - d / bigB;
  }
  return [f1, f2, f3, f4];
}

/** E_ape(行动后局面, 行动阶段开始局面, 视角) — 纯排序工具 */
export function evalApe(post: GameState, start: GameState, seat: number): number {
  const f = apeFeatures(post, start, seat);
  const w = isLatePhaseLocal(post) ? APE_WEIGHTS.late : APE_WEIGHTS.pre;
  let sum = 0;
  for (let i = 0; i < 4; i++) sum += w[i] * f[i];
  return sum;
}
