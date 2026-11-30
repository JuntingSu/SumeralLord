// measure-action-phase-related.ts — 只读统计：重放对局日志，在每个行动阶段入口（ACTION 相位起点）度量
//   a. turn / 先手后手  b. 每个可动兵的广义可达集  c. 相关兵集合数量（相关图连通分量数）
//
// 口径（train/discuss 讨论稿02）：
//   - 可动兵 = hasMovement && !(isLinked && strength===1)（§0/§2.2，含断兵可动兵）。
//   - 基础可达集（％１.２）：删除所有其他兵，仅保留 友方连兵（占格排除）与 敌方据点兵；
//     敌方据点兵 的格是进攻目标 → 计入可达集（文档字面：排除只针对友方连兵；这也是 ％１.２.１ 规则 2/3
//     前提"可达集包含敌方据点"能成立的前提；与第一批脚本"敌方据点格排除"口径不同，此处按文档改含）；
//     邻格触发接触失活终点步；海洋→平原/据点 终点步；步数上限 = 兵力+1；不含起点。
//   - 广义可达集（％１.２.１）三条规则（前提均针对基础集、不链式传递）：
//       R1 基础集含某网络某点割集的全部成员 → 该割集残集兵坐标加入；
//       R2 基础集含敌方据点 → 据点周围坐标加入；
//       R3 基础集含某网络的全部据点 → 该网络全部兵坐标加入。
//     点割集 = 网络极小点割集（大小 1~3，允许含据点成员，即 广义点割集 口径）；残集 = 删除割集后
//     所有无据点分支的并集（％０.４）。枚举优化：R1 前提要求割集 ⊆ 基础集，故只需在
//     "网络成员 ∩ 基础集" 的小候选池内枚举子集，极小性（无真子集为割集）在同池内判定即完备。
//   - 相关兵集合（％１.３）：顶点 = 全体可动兵；边 = 两兵广义可达集相交；相关兵集合 = 相关图连通分量。
//
// 输出：逐阶段明细 JSONL（outPath）+ 控制台聚合报告。
// 用法：npx tsx il-ppo/scripts/measure-action-phase-related.ts [logsDir] [from] [games] [outPath]
import { createWriteStream, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  applyIntent, initState, neighborsOf, isFullBreak, isStrongholdTerrain, isNeutralOwner,
  TERRAIN, TERRAIN_PROPS,
} from '@dl/shared';
import type { BoardGeometry, GameState } from '@dl/shared';
import { parseLogText } from '../env/env.js';

const TRAIN_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LOGS_DEFAULT = path.join(TRAIN_ROOT, 'v1', 'runs', 'logs-v45v65-argmax');
const OUT_DEFAULT = path.join(TRAIN_ROOT, 'il-ppo', 'runs', 'action-phase-related.jsonl');

const arg = (i: number, dflt: string): string => (process.argv[i] && process.argv[i].length > 0 ? process.argv[i] : dflt);
const logsDir = arg(2, LOGS_DEFAULT);
const FROM = Number(arg(3, '0'));
const GAMES = Number(arg(4, 'Infinity'));
const outPath = arg(5, OUT_DEFAULT);

// ---------- 基础可达集（％１.２，敌方据点格计入） ----------

function baseReachableSet(
  from: number, strength: number, terrain: number[], neighbors: number[][],
  friendlyLinked: Uint8Array, enemyStrongholds: Set<number>,
): { set: Uint8Array; list: number[] } {
  const n = terrain.length;
  const set = new Uint8Array(n);
  const list: number[] = [];
  const budget = strength + 1;
  if (budget <= 0) return { set, list };
  const best = new Int16Array(n).fill(-1);
  const queue: Array<{ tile: number; left: number; fromTerrain: number }> = [
    { tile: from, left: budget, fromTerrain: terrain[from] },
  ];
  let head = 0;
  while (head < queue.length) {
    const cur = queue[head++];
    for (const nb of neighbors[cur.tile]) {
      if (nb === from) continue; // 不含起点
      const t = terrain[nb];
      if (isFullBreak(t)) continue;
      if (friendlyLinked[nb]) continue; // 友方连兵占格不可进入
      // 敌方据点格：保留兵 → 进攻目标 → 计入可达集（非终点步，除非邻接另一敌方据点触发接触失活）
      let terminal = false;
      if (TERRAIN_PROPS[t].oceanEnterInactive && cur.fromTerrain === TERRAIN.OCEAN) terminal = true;
      if (!terminal) {
        for (const nn of neighbors[nb]) {
          if (enemyStrongholds.has(nn)) {
            terminal = true;
            break;
          }
        }
      }
      if (!set[nb]) {
        set[nb] = 1;
        list.push(nb);
      }
      const left = cur.left - 1;
      if (terminal || left <= 0 || left <= best[nb]) continue;
      best[nb] = left;
      queue.push({ tile: nb, left, fromTerrain: t });
    }
  }
  return { set, list };
}

// ---------- 敌方连兵网络（与 env/networks.ts 成员口径一致；仅敌方势力，1v1 即对手） ----------

interface Net {
  members: number[];
  strongholds: number[];
  /** 网络内邻接（成员下标 ↔ 成员下标） */
  adjIdx: number[][];
  /** 成员下标 → 是否据点 */
  strongIdx: Uint8Array;
  /** 成员键（缓存用） */
  key: string;
}

function enemyNetworksOf(state: GameState, seat: number, neighbors: number[][]): Net[] {
  const n = state.tiles.length;
  const assigned = new Uint8Array(n);
  const nets: Net[] = [];
  for (let i = 0; i < n; i++) {
    const s = state.tiles[i].soldier;
    if (!s || !s.isLinked || assigned[i] || s.owner === seat || isNeutralOwner(s.owner)) continue;
    if (!isStrongholdTerrain(state.tiles[i].terrain)) continue;
    const owner = s.owner;
    const members: number[] = [];
    const q = [i];
    assigned[i] = 1;
    let h = 0;
    while (h < q.length) {
      const cur = q[h++];
      members.push(cur);
      for (const nb of neighbors[cur]) {
        if (assigned[nb]) continue;
        const o = state.tiles[nb].soldier;
        if (o && o.isLinked && o.owner === owner) {
          assigned[nb] = 1;
          q.push(nb);
        }
      }
    }
    members.sort((a, b) => a - b);
    const strongholds = members.filter((t) => isStrongholdTerrain(state.tiles[t].terrain));
    const strongIdx = new Uint8Array(members.length);
    strongholds.forEach((t) => {
      strongIdx[members.indexOf(t)] = 1;
    });
    const memberPos = new Map<number, number>();
    members.forEach((t, k) => memberPos.set(t, k));
    const adjIdx = members.map((t) =>
      neighbors[t].filter((nb) => memberPos.has(nb)).map((nb) => memberPos.get(nb)!),
    );
    nets.push({ members, strongholds, adjIdx, strongIdx, key: members.join(',') });
  }
  return nets;
}

// ---------- R1 点割集：候选池 = 网络成员 ∩ 基础集，枚举极小割集（大小 ≤3），残集并集 ----------

/**
 * 枚举该兵基础集内满足的网络极小点割集并加入残集坐标。
 * 前提"割集 ⊆ 基础集"使只需在网络成员∩基础集的小候选池内枚举子集；极小性（无真子集为割集）
 * 在同池内判定即完备。entryCache：同一入口内 (网络, 割集) 的评估结果（有效=残集 / 无效=null）
 * 跨兵共享，避免重复 BFS。割集一律以成员下标表示，缓存键 = 下标整数编码（无碰撞，见 keyOf）。
 */
function addRule1(
  gen: Uint8Array, list: number[], baseSet: Uint8Array, net: Net,
  entryCache: Map<number, number[] | null>,
): number {
  // C = 成员下标，其格在基础集内（members 升序 → C 升序）
  const C: number[] = [];
  for (let i = 0; i < net.members.length; i++) if (baseSet[net.members[i]]) C.push(i);
  if (C.length === 0) return 0;
  const V = net.members.length;
  const { adjIdx, strongIdx, members } = net;
  const visited = new Int32Array(V);
  const removedMark = new Int32Array(V);
  let stamp = 0;
  /** 返回残集坐标（删除割集后所有无据点分支的并集）；不是割集返回 null。remIdx 升序 */
  const evalCut = (remIdx: number[], remLen: number): number[] | null => {
    stamp++;
    for (let k = 0; k < remLen; k++) removedMark[remIdx[k]] = stamp;
    let withStrong = 0;
    const residual: number[] = [];
    for (let i = 0; i < V; i++) {
      if (removedMark[i] === stamp || visited[i] === stamp) continue;
      const q = [i];
      visited[i] = stamp;
      let h = 0;
      let hasStrong = false;
      const comp: number[] = [];
      while (h < q.length) {
        const cur = q[h++];
        comp.push(cur);
        if (strongIdx[cur]) hasStrong = true;
        for (const nb of adjIdx[cur]) {
          if (removedMark[nb] === stamp || visited[nb] === stamp) continue;
          visited[nb] = stamp;
          q.push(nb);
        }
      }
      if (hasStrong) withStrong++;
      else for (const c of comp) residual.push(members[c]);
    }
    return withStrong > 0 && residual.length > 0 ? residual : null;
  };
  /** 单次评估 + 入口级缓存；键 = 升序下标的整数编码（V<256 时无碰撞） */
  const evalCached = (idx: number[]): number[] | null => {
    const a = idx[0] ?? 0;
    const b = idx[1] ?? 0;
    const c = idx[2] ?? 0;
    const key = a + b * 256 + c * 65536;
    let res = entryCache.get(key);
    if (res === undefined) {
      res = evalCut(idx, idx.length);
      entryCache.set(key, res);
    }
    return res;
  };

  let added = 0;
  const addResidual = (res: number[] | null): void => {
    if (!res) return;
    for (const t of res) {
      if (!gen[t]) {
        gen[t] = 1;
        list.push(t);
        added++;
      }
    }
  };

  // 大小 1
  const cut1 = new Set<number>();
  for (const a of C) if (evalCached([a])) cut1.add(a);
  for (const a of cut1) addResidual(evalCached([a]));
  if (C.length < 2) return added;
  // 大小 2（跳过含 size-1 割集成员的组合 → 非极小）
  const pairKey = new Set<number>();
  for (let i = 0; i < C.length; i++) {
    for (let j = i + 1; j < C.length; j++) {
      const a = C[i];
      const b = C[j];
      if (cut1.has(a) || cut1.has(b)) continue;
      const res = evalCached([a, b]);
      if (!res) continue;
      pairKey.add(a * 4096 + b);
      addResidual(res);
    }
  }
  if (C.length < 3) return added;
  // 大小 3（跳过含 size-1 割集成员或 size-2 割集对的组合）
  for (let i = 0; i < C.length; i++) {
    for (let j = i + 1; j < C.length; j++) {
      for (let k = j + 1; k < C.length; k++) {
        const a = C[i];
        const b = C[j];
        const c = C[k];
        if (cut1.has(a) || cut1.has(b) || cut1.has(c)) continue;
        if (pairKey.has(a * 4096 + b) || pairKey.has(a * 4096 + c) || pairKey.has(b * 4096 + c)) continue;
        addResidual(evalCached([a, b, c]));
      }
    }
  }
  return added;
}

// ---------- 聚合器 ----------

type Side = 'first' | 'second';

interface SideAgg {
  entries: number;
  movableSum: number;
  movableMax: number;
  movableHist: Map<number, number>;
  compSum: number;
  compMax: number;
  compHist: Map<number, number>;
  compByTurn: Map<number, { n: number; sum: number }>;
  compSizeHist: Map<number, number>;
  genSizes: number[];
  baseSizes: number[];
  ruleFire: Record<'r1' | 'r2' | 'r3', number>;
  ruleAddedSum: Record<'r1' | 'r2' | 'r3', number>;
  cross: Map<number, { n: number; baseSum: number; genSum: number }>;
}

interface Acc {
  games: number;
  parseFail: number;
  intents: number;
  ok: number;
  rejected: number;
  entries: number;
  zeroLen: number;
  winnerChecked: number;
  winnerMismatch: number;
  turnsPerGame: number[];
  side: Record<Side, SideAgg>;
  board: Map<string, { games: number; entries: number }>;
}

function newSideAgg(): SideAgg {
  return {
    entries: 0, movableSum: 0, movableMax: 0, movableHist: new Map(),
    compSum: 0, compMax: 0, compHist: new Map(), compByTurn: new Map(), compSizeHist: new Map(),
    genSizes: [], baseSizes: [], ruleFire: { r1: 0, r2: 0, r3: 0 }, ruleAddedSum: { r1: 0, r2: 0, r3: 0 },
    cross: new Map(),
  };
}

function newAcc(): Acc {
  return {
    games: 0, parseFail: 0, intents: 0, ok: 0, rejected: 0, entries: 0, zeroLen: 0,
    winnerChecked: 0, winnerMismatch: 0, turnsPerGame: [],
    side: { first: newSideAgg(), second: newSideAgg() },
    board: new Map(),
  };
}

const bump = (m: Map<number, number>, k: number): void => {
  m.set(k, (m.get(k) ?? 0) + 1);
};

function turnBucket(turn: number): number {
  if (turn <= 5) return 1;
  if (turn <= 10) return 2;
  if (turn <= 15) return 3;
  if (turn <= 20) return 4;
  return 5;
}
const BUCKET_LABEL = ['', '1-5', '6-10', '11-15', '16-20', '21+'];

// ---------- 入口度量与落盘 ----------

interface SoldierRec {
  tile: number;
  strength: number;
  isLinked: boolean;
  base: number;
  gen: number;
  r1: number;
  r2: number;
  r3: number;
}

function intersectLists(aList: number[], aSet: Uint8Array, bList: number[], bSet: Uint8Array): boolean {
  if (aList.length > bList.length) return intersectLists(bList, bSet, aList, aSet);
  for (const t of aList) if (bSet[t]) return true;
  return false;
}

function emitEntry(
  state: GameState, gameId: string, startSeat: number, terrain: number[], neighbors: number[][],
  out: ReturnType<typeof createWriteStream>, acc: Acc, zeroLen: boolean,
): void {
  const seat = state.currentSeat;
  const n = state.tiles.length;
  const friendlyLinked = new Uint8Array(n);
  const enemyStrongholds = new Set<number>();
  const movables: number[] = [];
  for (let i = 0; i < n; i++) {
    const s = state.tiles[i].soldier;
    if (!s) continue;
    if (s.owner === seat) {
      if (s.isLinked) friendlyLinked[i] = 1;
      if (s.hasMovement && !(s.isLinked && s.strength === 1)) movables.push(i);
    } else if (isStrongholdTerrain(terrain[i]) && !isNeutralOwner(s.owner)) {
      enemyStrongholds.add(i);
    }
  }
  const enemyNetworks = enemyNetworksOf(state, seat, neighbors);
  // 每网络一个 (割集下标编码 → 残集/null) 缓存，入口内跨兵共享（整数键不含网络身份，须按网络隔离）
  const entryCaches = enemyNetworks.map(() => new Map<number, number[] | null>());

  // 每可动兵广义可达集
  const genLists: number[][] = [];
  const genSets: Uint8Array[] = [];
  const soldiers: SoldierRec[] = [];
  for (const tile of movables) {
    const s = state.tiles[tile].soldier!;
    const base = baseReachableSet(tile, s.strength, terrain, neighbors, friendlyLinked, enemyStrongholds);
    const gen = new Uint8Array(n);
    const list: number[] = [];
    let r1 = 0;
    let r2 = 0;
    let r3 = 0;
    for (const t of base.list) gen[t] = 1;
    list.push(...base.list);
    for (let ni = 0; ni < enemyNetworks.length; ni++) {
      const net = enemyNetworks[ni];
      r1 += addRule1(gen, list, base.set, net, entryCaches[ni]);
      if (net.strongholds.every((sh) => base.set[sh])) {
        for (const m of net.members) {
          if (!gen[m]) {
            gen[m] = 1;
            list.push(m);
            r3++;
          }
        }
      }
    }
    for (const sh of enemyStrongholds) {
      if (base.set[sh]) {
        for (const nb of neighbors[sh]) {
          if (!gen[nb]) {
            gen[nb] = 1;
            list.push(nb);
            r2++;
          }
        }
      }
    }
    genLists.push(list);
    genSets.push(gen);
    soldiers.push({ tile, strength: s.strength, isLinked: s.isLinked, base: base.list.length, gen: list.length, r1, r2, r3 });
  }

  // 相关图连通分量（顶点 = 可动兵；边 = 广义可达集相交）
  const m = movables.length;
  const parent = Array.from({ length: m }, (_, i) => i);
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  for (let i = 0; i < m; i++) {
    for (let j = i + 1; j < m; j++) {
      if (intersectLists(genLists[i], genSets[i], genLists[j], genSets[j])) {
        const a = find(i);
        const b = find(j);
        if (a !== b) parent[b] = a;
      }
    }
  }
  const compSize = new Map<number, number>();
  for (let i = 0; i < m; i++) {
    const r = find(i);
    compSize.set(r, (compSize.get(r) ?? 0) + 1);
  }
  const components = [...compSize.values()];
  const relatedSets = components.length;

  out.write(
    JSON.stringify({
      game: gameId, turn: state.turn, seat, first: seat === startSeat, zeroLen,
      rows: state.rows, columns: state.columns, movableCount: m, relatedSets, components, soldiers,
    }) + '\n',
  );

  // 聚合
  acc.entries++;
  if (zeroLen) acc.zeroLen++;
  const side: Side = seat === startSeat ? 'first' : 'second';
  const sg = acc.side[side];
  sg.entries++;
  sg.movableSum += m;
  sg.movableMax = Math.max(sg.movableMax, m);
  bump(sg.movableHist, m);
  sg.compSum += relatedSets;
  sg.compMax = Math.max(sg.compMax, relatedSets);
  bump(sg.compHist, relatedSets);
  const tb = turnBucket(state.turn);
  const cb = sg.compByTurn.get(tb) ?? { n: 0, sum: 0 };
  cb.n++;
  cb.sum += relatedSets;
  sg.compByTurn.set(tb, cb);
  for (const sz of components) bump(sg.compSizeHist, sz);
  for (const rec of soldiers) {
    sg.genSizes.push(rec.gen);
    sg.baseSizes.push(rec.base);
    if (rec.r1 > 0) {
      sg.ruleFire.r1++;
      sg.ruleAddedSum.r1 += rec.r1;
    }
    if (rec.r2 > 0) {
      sg.ruleFire.r2++;
      sg.ruleAddedSum.r2 += rec.r2;
    }
    if (rec.r3 > 0) {
      sg.ruleFire.r3++;
      sg.ruleAddedSum.r3 += rec.r3;
    }
    const c = sg.cross.get(rec.strength) ?? { n: 0, baseSum: 0, genSum: 0 };
    c.n++;
    c.baseSum += rec.base;
    c.genSum += rec.gen;
    sg.cross.set(rec.strength, c);
  }
  const sizeKey = `${state.rows}x${state.columns}`;
  const bd = acc.board.get(sizeKey) ?? { games: 0, entries: 0 };
  bd.entries++;
  acc.board.set(sizeKey, bd);
}

// ---------- 对局重放 ----------

function parseGameOverWinner(text: string): number {
  for (const line of text.split('\n')) {
    if (!line.includes('GAME_OVER')) continue;
    try {
      const o = JSON.parse(line) as { winningTeam?: number };
      return typeof o.winningTeam === 'number' ? o.winningTeam : -1;
    } catch {
      return -1;
    }
  }
  return -1;
}

function runGame(text: string, acc: Acc, out: ReturnType<typeof createWriteStream>): void {
  const parsed = parseLogText(text);
  if (!parsed) {
    acc.parseFail++;
    return;
  }
  const init = initState({
    map: parsed.start.map,
    seatAssignments: parsed.start.seatAssignments,
    timeSettings: parsed.start.timeSettings,
    seed: parsed.start.seed,
  });
  let state = init.state;
  const gameId = parsed.start.gameId ?? '';
  const geo: BoardGeometry = { rows: state.rows, columns: state.columns, cylindrical: state.cylindrical };
  const terrain = state.tiles.map((t) => t.terrain);
  const neighbors = Array.from({ length: terrain.length }, (_, i) => neighborsOf(i, geo));
  const startSeat = state.currentSeat;
  const sizeKey = `${state.rows}x${state.columns}`;

  let lastKey = '';
  let maxTurn = state.turn;
  for (const it of parsed.intents) {
    const key = `${state.turn}|${state.currentSeat}`;
    if (key !== lastKey) {
      emitEntry(state, gameId, startSeat, terrain, neighbors, out, acc, state.phase !== 'ACTION');
      lastKey = key;
    }
    const r = applyIntent(state, { actor: { kind: 'PLAYER', seat: it.fromSeat }, intent: it.intent });
    if (r.ok) {
      state = r.state;
      acc.ok++;
    } else acc.rejected++;
    acc.intents++;
    if (state.turn > maxTurn) maxTurn = state.turn;
    if (state.finished) break;
  }

  const logWinner = parseGameOverWinner(text);
  const replayWinner = state.finished && state.winningTeam !== null && state.winningTeam !== undefined
    ? state.winningTeam
    : -1;
  if (logWinner >= 0) {
    acc.winnerChecked++;
    if (replayWinner !== logWinner) acc.winnerMismatch++;
  }
  acc.turnsPerGame.push(maxTurn);
  const bd = acc.board.get(sizeKey);
  if (bd) bd.games++;
  acc.games++;
}

// ---------- 报告 ----------

function sorted(arr: number[]): number[] {
  return [...arr].sort((a, b) => a - b);
}
function pct(arr: number[], q: number): number {
  if (arr.length === 0) return NaN;
  return arr[Math.min(arr.length - 1, Math.floor((arr.length - 1) * q))];
}
function mean(arr: number[]): number {
  if (arr.length === 0) return NaN;
  return arr.reduce((a, b) => a + b, 0) / arr.length;
}
function exactHist(m: Map<number, number>, cap: number): string {
  const out: string[] = [];
  for (let k = 0; k <= cap; k++) {
    const v = m.get(k);
    if (v !== undefined) out.push(`${k}:${v}`);
  }
  const rest = [...m.entries()].filter(([k]) => k > cap).reduce((a, [, v]) => a + v, 0);
  if (rest > 0) out.push(`${cap + 1}+:${rest}`);
  return out.join(' ');
}
function rangeHist(arr: number[], cap = 30): string {
  const exact = new Map<number, number>();
  const groups = new Map<string, number>();
  for (const v of arr) {
    if (v <= cap) exact.set(v, (exact.get(v) ?? 0) + 1);
    else {
      const lo = Math.floor((v - cap - 1) / 5) * 5 + cap + 1;
      groups.set(`${lo}-${lo + 4}`, (groups.get(`${lo}-${lo + 4}`) ?? 0) + 1);
    }
  }
  const out = [...exact.entries()].sort((a, b) => a[0] - b[0]).map(([k, v]) => `${k}:${v}`);
  out.push(...[...groups.entries()].sort((a, b) => a[0].localeCompare(b[0], 'en', { numeric: true })).map(([k, v]) => `${k}:${v}`));
  return out.join(' ');
}

function report(acc: Acc, elapsedMs: number): void {
  const fmt = (x: number): string => (Number.isNaN(x) ? 'n/a' : x.toFixed(2));
  const { side } = acc;
  console.log('\n==================== 广义可达集与相关兵集合统计 ====================');
  console.log(`目录=${logsDir}`);
  console.log(`局数=${acc.games}（解析失败=${acc.parseFail}）  意图=${acc.intents}（接受=${acc.ok} 拒绝=${acc.rejected}）`);
  console.log(`行动阶段入口=${acc.entries}（先手=${side.first.entries} 后手=${side.second.entries} 零长=${acc.zeroLen}）`);
  console.log(`终局胜方校验：一致=${acc.winnerChecked - acc.winnerMismatch}/${acc.winnerChecked} 不一致=${acc.winnerMismatch}${acc.winnerMismatch > 0 ? ' ★重放与日志分歧★' : ''}`);
  const turns = sorted(acc.turnsPerGame);
  console.log(`每局回合数：均值=${fmt(mean(turns))} 最大=${turns.length > 0 ? turns[turns.length - 1] : 'n/a'}  耗时=${(elapsedMs / 1000).toFixed(1)}s`);

  console.log('\n—— 相关兵集合数量（每行动阶段入口的连通分量数） ——');
  for (const name of ['first', 'second'] as Side[]) {
    const s = side[name];
    const tag = name === 'first' ? '先手' : '后手';
    if (s.entries === 0) {
      console.log(`${tag}：无样本`);
      continue;
    }
    console.log(`${tag}：均值=${fmt(s.compSum / s.entries)} 最大=${s.compMax}  分布: ${exactHist(s.compHist, 12)}`);
  }
  console.log('按回合段（均值 先手/后手）：');
  for (let b = 1; b <= 5; b++) {
    const f = side.first.compByTurn.get(b);
    const sc = side.second.compByTurn.get(b);
    const fStr = f ? fmt(f.sum / f.n) + `(n=${f.n})` : '—';
    const sStr = sc ? fmt(sc.sum / sc.n) + `(n=${sc.n})` : '—';
    console.log(`  ${BUCKET_LABEL[b].padEnd(5)}: 先手=${fStr}  后手=${sStr}`);
  }

  console.log('\n—— 组件大小分布（全部相关兵集合，含孤立兵=大小1） ——');
  for (const name of ['first', 'second'] as Side[]) {
    const s = side[name];
    const tag = name === 'first' ? '先手' : '后手';
    if (s.compSizeHist.size === 0) continue;
    const total = [...s.compSizeHist.values()].reduce((a, b) => a + b, 0);
    const sum = [...s.compSizeHist.entries()].reduce((a, [k, v]) => a + k * v, 0);
    console.log(`${tag}：组件总数=${total} 平均大小=${fmt(sum / total)}  分布: ${exactHist(s.compSizeHist, 8)}`);
  }

  console.log('\n—— 可动兵数量（每入口，上下文） ——');
  for (const name of ['first', 'second'] as Side[]) {
    const s = side[name];
    console.log(`${name === 'first' ? '先手' : '后手'}：均值=${fmt(s.movableSum / Math.max(1, s.entries))} 最大=${s.movableMax}  分布: ${exactHist(s.movableHist, 12)}`);
  }

  console.log('\n—— 每可动兵 广义可达集大小 ——');
  for (const name of ['first', 'second'] as Side[]) {
    const sg = side[name];
    const tag = name === 'first' ? '先手' : '后手';
    if (sg.genSizes.length === 0) {
      console.log(`${tag}：无样本`);
      continue;
    }
    const gn = sorted(sg.genSizes);
    const bs = sorted(sg.baseSizes);
    console.log(`${tag} 样本=${sg.genSizes.length}`);
    console.log(`  广义集：均值=${fmt(mean(gn))} 最大=${gn[gn.length - 1]} p50=${pct(gn, 0.5)} p95=${pct(gn, 0.95)} p99=${pct(gn, 0.99)}  分布: ${rangeHist(sg.genSizes, 25)}`);
    console.log(`  基础集：均值=${fmt(mean(bs))} 最大=${bs[bs.length - 1]} p50=${pct(bs, 0.5)} p95=${pct(bs, 0.95)} p99=${pct(bs, 0.99)}`);
  }

  console.log('\n—— 规则贡献（R1 点割集残集 / R2 据点周围 / R3 全网络） ——');
  for (const name of ['first', 'second'] as Side[]) {
    const sg = side[name];
    const tag = name === 'first' ? '先手' : '后手';
    if (sg.genSizes.length === 0) continue;
    const n = sg.genSizes.length;
    const line = (r: 'r1' | 'r2' | 'r3'): string =>
      `${fmt((sg.ruleFire[r] / n) * 100)}%（触发${sg.ruleFire[r]}兵，平均新增${fmt(sg.ruleAddedSum[r] / Math.max(1, sg.ruleFire[r]))}格）`;
    console.log(`${tag}：R1=${line('r1')}  R2=${line('r2')}  R3=${line('r3')}`);
  }

  console.log('\n—— 广义可达集 × 兵力 交叉（均值） ——');
  for (const name of ['first', 'second'] as Side[]) {
    const sg = side[name];
    const tag = name === 'first' ? '先手' : '后手';
    const rows = [...sg.cross.entries()].sort((a, b) => a[0] - b[0]).slice(0, 20);
    if (rows.length === 0) continue;
    console.log(`[${tag}] 兵力  n      基础均值  广义均值`);
    for (const [k, c] of rows) {
      console.log(`  ${String(k).padStart(4)}  ${String(c.n).padStart(6)}  ${fmt(c.baseSum / c.n).padStart(8)}  ${fmt(c.genSum / c.n).padStart(8)}`);
    }
  }

  console.log('\n—— 棋盘大小 ——');
  for (const [k, bd] of [...acc.board.entries()].sort((a, b) => a[0].localeCompare(b[0], 'en', { numeric: true }))) {
    console.log(`  ${k}: 局数=${bd.games} 入口=${bd.entries}`);
  }
}

// ---------- 主流程 ----------

function main(): void {
  const files = readdirSync(logsDir)
    .filter((f) => /^game-(\d+)\.jsonl$/.test(f))
    .map((f) => ({ f, n: parseInt(f.match(/^game-(\d+)/)![1], 10) }))
    .filter((x) => x.n >= FROM)
    .sort((a, b) => a.n - b.n)
    .slice(0, GAMES);
  console.log(`[related] 局数=${files.length} from game-${String(FROM).padStart(6, '0')} logsDir=${logsDir}`);
  const acc = newAcc();
  const out = createWriteStream(outPath, { flags: 'w' });
  const t0 = Date.now();
  let done = 0;
  for (const { f, n } of files) {
    runGame(readFileSync(path.join(logsDir, f), 'utf8'), acc, out);
    if (++done % 100 === 0) console.log(`[related] ${done}/${files.length} (game-${String(n).padStart(6, '0')})`);
  }
  out.end();
  console.log(`[related] 完成 ${done} 局，明细 → ${outPath}`);
  report(acc, Date.now() - t0);
}

main();
