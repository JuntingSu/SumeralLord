// measure-action-phase.ts — 只读统计：重放对局日志，在每个行动阶段入口（ACTION 相位起点）度量
//   a. turn（当前回合数）  b. 先手/后手 + 可动兵数量  c. 每可动兵：兵力 / 可达集大小 / 操作树叶链数  d. 地图大小
// 输出：逐阶段明细 JSONL（outPath）+ 控制台聚合报告（按先手/后手分组）。
//
// 口径（train/discuss）：
//   - 可动兵 = hasMovement && !(isLinked && strength===1)（reducer hasMovableSoldier 同口径，§0/§2.2）。
//   - 可达集 = 讨论稿02 ％１.２ 可达坐标集：删除所有其他兵，仅保留 友方连兵（占格从可达集排除）与
//     敌方据点兵（占格排除、邻格触发接触失活终点步）；从该兵出发步数 ≤ 兵力+1；
//     海洋→平原/据点（海洋进入失活）与接触失活均为终点步（写入可达、不再扩展）。大小 = ≥1 步可达格数（不含起点）。
//   - 操作树 = 阶段级设计 §4.3/%2.1.4：纯地形限制生成（无视一切占位）、深度上限 = 兵力+1、
//     海洋→平原/据点终点步截止、允许空间折返（无 visited 集）。叶链数 = 全部最大可行运动路径条数。
//     子树与路径历史无关（意图合法性只取决于当前格地形与剩余深度）→ 记忆化 DAG G(tile, depth, prevIsOcean)，
//     按 mapId 缓存、随最大兵力增长补算，任意兵力 O(1) 查表。
//
// 用法：npx tsx il-ppo/scripts/measure-action-phase.ts [logsDir] [from] [games] [outPath]
import { createWriteStream, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  applyIntent, initState, neighborsOf, hexDistance, isFullBreak, isStrongholdTerrain, isNeutralOwner,
  TERRAIN, TERRAIN_PROPS,
} from '@dl/shared';
import type { BoardGeometry, GameState } from '@dl/shared';
import { parseLogText } from '../env/env.js';

const TRAIN_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LOGS_DEFAULT = path.join(TRAIN_ROOT, 'v1', 'runs', 'logs-v45v65-argmax');
const OUT_DEFAULT = path.join(TRAIN_ROOT, 'il-ppo', 'runs', 'action-phase-stats.jsonl');

const arg = (i: number, dflt: string): string => (process.argv[i] && process.argv[i].length > 0 ? process.argv[i] : dflt);
const logsDir = arg(2, LOGS_DEFAULT);
const FROM = Number(arg(3, '0'));
const GAMES = Number(arg(4, 'Infinity'));
const outPath = arg(5, OUT_DEFAULT);

// ---------- 操作树记忆化（按 mapId 缓存；地图静态 → 全目录复用） ----------

interface OpTreeMemo {
  mapId: string;
  n: number;
  terrain: number[];
  /** 物理邻居（可达集 BFS 用） */
  neighbors: number[][];
  /** 地形合法后继：to≠from、非全断、hexDist ≤ 目标格地形 moveDistance（无视一切占位） */
  children: number[][];
  /** 已计算的最大深度（步数） */
  depth: number;
  /** 叶链数，扁平布局 [tile*2 + prevIsOcean][depth]（stride = depth+1）；depth 0 层恒为 1 */
  g: Float64Array;
}

const memoByMap = new Map<string, OpTreeMemo>();

function buildMemo(mapId: string, terrain: number[], geo: BoardGeometry): OpTreeMemo {
  const n = terrain.length;
  const neighbors = Array.from({ length: n }, (_, i) => neighborsOf(i, geo));
  const children = neighbors.map((nbs, i) =>
    nbs.filter((nb) => nb !== i && !isFullBreak(terrain[nb]) && hexDistance(i, nb, geo) <= (TERRAIN_PROPS[terrain[nb]]?.moveDistance ?? 0)),
  );
  // depth 0 层：剩余步数 0 → 节点自身即最大路径终点 → 叶链数 1
  return { mapId, n, terrain, neighbors, children, depth: 0, g: new Float64Array(n * 2 * 1).fill(1) };
}

function ensureDepth(memo: OpTreeMemo, d: number): void {
  if (memo.depth >= d) return;
  const D = d;
  const n = memo.n;
  const stride = D + 1;
  const g = new Float64Array(n * 2 * stride);
  for (let t = 0; t < n; t++) {
    for (let p = 0; p < 2; p++) {
      const srcBase = (t * 2 + p) * (memo.depth + 1);
      const dstBase = (t * 2 + p) * stride;
      for (let dd = 0; dd <= memo.depth; dd++) g[dstBase + dd] = memo.g[srcBase + dd];
    }
  }
  for (let dd = memo.depth + 1; dd <= D; dd++) {
    for (let t = 0; t < n; t++) {
      const terr = memo.terrain[t];
      for (let p = 0; p < 2; p++) {
        // 终点步（海洋→平原/据点）：到达即失活，无子节点 → 该节点自身即一条最大路径
        const terminal = p === 1 && (terr === TERRAIN.PLAIN || terr === TERRAIN.CITY);
        if (terminal) {
          g[(t * 2 + p) * stride + dd] = 1;
          continue;
        }
        const kids = memo.children[t];
        let v = 0;
        if (kids.length === 0) {
          v = 1; // 无后继 → 自身即最大路径终点
        } else {
          const prevOcean = terr === TERRAIN.OCEAN ? 1 : 0;
          for (const k of kids) v += g[(k * 2 + prevOcean) * stride + (dd - 1)];
        }
        g[(t * 2 + p) * stride + dd] = v;
      }
    }
  }
  memo.g = g;
  memo.depth = D;
}

/** 操作树叶链数：起始格 tile、深度上限 = 兵力+1（起点无到达边，prevIsOcean=0） */
function opTreeLeaves(memo: OpTreeMemo, tile: number, depth: number): number {
  ensureDepth(memo, depth);
  return memo.g[(tile * 2 + 0) * (memo.depth + 1) + depth];
}

// ---------- 可达集（讨论稿02 ％１.２ 口径） ----------

/**
 * 场景构造：删除所有其他兵，仅保留 友方连兵（占格排除）与 敌方据点兵（占格排除、邻格触发接触失活终点步）。
 * 从 from 出发步数 ≤ 兵力+1；海洋→平原/据点 与 接触失活 为终点步（写入可达、不扩展）。不含起点。
 */
function reachableSetSize(
  from: number, strength: number,
  terrain: number[], neighbors: number[][], friendlyLinked: Uint8Array, enemyStronghold: Set<number>,
): number {
  const budget = strength + 1;
  if (budget <= 0) return 0;
  const n = terrain.length;
  const reached = new Uint8Array(n);
  const best = new Int16Array(n).fill(-1); // 非终点步到达的最大剩余步数（决定是否继续扩展）
  let count = 0;
  const queue: Array<{ tile: number; left: number; fromTerrain: number }> = [
    { tile: from, left: budget, fromTerrain: terrain[from] },
  ];
  let head = 0;
  while (head < queue.length) {
    const cur = queue[head++];
    for (const nb of neighbors[cur.tile]) {
      if (nb === from) continue; // 可达集不含起点
      const t = terrain[nb];
      if (isFullBreak(t)) continue;
      if (friendlyLinked[nb]) continue; // 友方连兵占格不可进入
      if (enemyStronghold.has(nb)) continue; // 敌方据点兵占格不可进入
      let terminal = false;
      if (TERRAIN_PROPS[t].oceanEnterInactive && cur.fromTerrain === TERRAIN.OCEAN) terminal = true;
      if (!terminal) {
        // 接触失活：落点邻接"接触失活"地形（据点）且驻有非同队兵 → 保留的敌方据点兵
        for (const nn of neighbors[nb]) {
          if (enemyStronghold.has(nn)) {
            terminal = true;
            break;
          }
        }
      }
      if (!reached[nb]) {
        reached[nb] = 1;
        count++;
      }
      const left = cur.left - 1;
      if (terminal || left <= 0 || left <= best[nb]) continue;
      best[nb] = left;
      queue.push({ tile: nb, left, fromTerrain: t });
    }
  }
  return count;
}

// ---------- 聚合器 ----------

type Side = 'first' | 'second';

interface SoldierAgg {
  strength: number[];
  reach: number[];
  leaves: number[];
  /** strength → { n, reachSum, leavesSum }（交叉均值表） */
  cross: Map<number, { n: number; reachSum: number; leavesSum: number }>;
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
  mapSizeGames: Map<string, number>;
  mapSizeEntries: Map<string, number>;
  side: Record<Side, { entries: number; movableSum: number; movableMax: number; movableHist: Map<number, number>; movableByTurn: Map<number, { n: number; sum: number }>; soldier: SoldierAgg }>;
}

function newAcc(): Acc {
  const newSide = (): Acc['side'][Side] => ({
    entries: 0, movableSum: 0, movableMax: 0, movableHist: new Map(),
    movableByTurn: new Map(),
    soldier: { strength: [], reach: [], leaves: [], cross: new Map() },
  });
  return {
    games: 0, parseFail: 0, intents: 0, ok: 0, rejected: 0, entries: 0, zeroLen: 0,
    winnerChecked: 0, winnerMismatch: 0, turnsPerGame: [],
    mapSizeGames: new Map(), mapSizeEntries: new Map(),
    side: { first: newSide(), second: newSide() },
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
  reach: number;
  leaves: number;
}

function emitEntry(
  state: GameState, gameId: string, startSeat: number, memo: OpTreeMemo,
  terrain: number[], neighbors: number[][], out: ReturnType<typeof createWriteStream>, acc: Acc, zeroLen: boolean,
): void {
  const seat = state.currentSeat;
  const n = state.tiles.length;
  const friendlyLinked = new Uint8Array(n);
  const enemyStronghold = new Set<number>();
  const movables: number[] = [];
  for (let i = 0; i < n; i++) {
    const s = state.tiles[i].soldier;
    if (!s) continue;
    if (s.owner === seat) {
      if (s.isLinked) friendlyLinked[i] = 1;
      if (s.hasMovement && !(s.isLinked && s.strength === 1)) movables.push(i);
    } else if (isStrongholdTerrain(terrain[i]) && !isNeutralOwner(s.owner)) {
      enemyStronghold.add(i);
    }
  }
  const soldiers: SoldierRec[] = movables.map((tile) => {
    const s = state.tiles[tile].soldier!;
    return {
      tile,
      strength: s.strength,
      isLinked: s.isLinked,
      reach: reachableSetSize(tile, s.strength, terrain, neighbors, friendlyLinked, enemyStronghold),
      leaves: opTreeLeaves(memo, tile, s.strength + 1),
    };
  });

  out.write(
    JSON.stringify({
      game: gameId, turn: state.turn, seat, first: seat === startSeat, zeroLen,
      rows: state.rows, columns: state.columns, movableCount: movables.length, soldiers,
    }) + '\n',
  );

  // 聚合
  acc.entries++;
  if (zeroLen) acc.zeroLen++;
  const sizeKey = `${state.rows}x${state.columns}`;
  acc.mapSizeEntries.set(sizeKey, (acc.mapSizeEntries.get(sizeKey) ?? 0) + 1);
  const side: Side = seat === startSeat ? 'first' : 'second';
  const s = acc.side[side];
  s.entries++;
  s.movableSum += movables.length;
  s.movableMax = Math.max(s.movableMax, movables.length);
  bump(s.movableHist, movables.length);
  const b = turnBucket(state.turn);
  const tb = s.movableByTurn.get(b) ?? { n: 0, sum: 0 };
  tb.n++;
  tb.sum += movables.length;
  s.movableByTurn.set(b, tb);
  for (const r of soldiers) {
    s.soldier.strength.push(r.strength);
    s.soldier.reach.push(r.reach);
    s.soldier.leaves.push(r.leaves);
    const c = s.soldier.cross.get(r.strength) ?? { n: 0, reachSum: 0, leavesSum: 0 };
    c.n++;
    c.reachSum += r.reach;
    c.leavesSum += r.leaves;
    s.soldier.cross.set(r.strength, c);
  }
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
  const mapId = parsed.start.map.id;
  let memo = memoByMap.get(mapId);
  if (!memo) {
    memo = buildMemo(mapId, terrain, geo);
    memoByMap.set(mapId, memo);
  }
  const neighbors = memo.neighbors;
  const startSeat = state.currentSeat;

  let lastKey = '';
  let maxTurn = state.turn;
  for (const it of parsed.intents) {
    const key = `${state.turn}|${state.currentSeat}`;
    if (key !== lastKey) {
      // 新 (turn, seat) 的第一条意图：ACTION → 正常入口；其他相位（ADD_POINT）→ 零长行动阶段（自动跳过）
      emitEntry(state, gameId, startSeat, memo, terrain, neighbors, out, acc, state.phase !== 'ACTION');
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

  // 终局校验：reducer 胜方 vs 日志 GAME_OVER（仅当日志有胜方；强制终结平局双方一致无需校验）
  const logWinner = parseGameOverWinner(text);
  const replayWinner = state.finished && state.winningTeam !== null && state.winningTeam !== undefined
    ? state.winningTeam
    : -1;
  if (logWinner >= 0) {
    acc.winnerChecked++;
    if (replayWinner !== logWinner) acc.winnerMismatch++;
  }
  acc.turnsPerGame.push(maxTurn);
  const sizeKey = `${state.rows}x${state.columns}`;
  acc.mapSizeGames.set(sizeKey, (acc.mapSizeGames.get(sizeKey) ?? 0) + 1);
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
/** 几何均值（log2 域），适合指数增长的量 */
function geoMeanLog2(arr: number[]): string {
  if (arr.length === 0) return 'n/a';
  let s = 0;
  for (const v of arr) s += Math.log2(Math.max(1, v));
  return `2^${(s / arr.length).toFixed(1)}`;
}
/** 精确直方图（值 ≤ cap），超出归入 cap+1 桶 */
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
/** 连续值分布：≤cap 精确值，超出按 5 宽分组（标签为区间） */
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
/** log2 分桶直方图：桶 k = [2^k, 2^(k+1)) */
function log2Hist(arr: number[]): string {
  const m = new Map<number, number>();
  for (const v of arr) {
    const b = v <= 0 ? 0 : Math.floor(Math.log2(v));
    m.set(b, (m.get(b) ?? 0) + 1);
  }
  return [...m.entries()].sort((a, b) => a[0] - b[0]).map(([k, v]) => `${k}:${v}`).join(' ');
}

function report(acc: Acc, elapsedMs: number): void {
  const { side } = acc;
  const fmt = (x: number): string => (Number.isNaN(x) ? 'n/a' : x.toFixed(2));
  console.log('\n==================== 行动阶段入口统计 ====================');
  console.log(`目录=${logsDir}`);
  console.log(`局数=${acc.games}（解析失败=${acc.parseFail}）  意图=${acc.intents}（接受=${acc.ok} 拒绝=${acc.rejected}）`);
  console.log(`行动阶段入口=${acc.entries}（先手=${side.first.entries} 后手=${side.second.entries} 零长=${acc.zeroLen}）`);
  console.log(`终局胜方校验：一致=${acc.winnerChecked - acc.winnerMismatch}/${acc.winnerChecked} 不一致=${acc.winnerMismatch}${acc.winnerMismatch > 0 ? ' ★重放与日志分歧★' : ''}`);
  const turns = sorted(acc.turnsPerGame);
  console.log(`每局回合数：均值=${fmt(mean(turns))} 最大=${turns.length > 0 ? turns[turns.length - 1] : 'n/a'}  耗时=${(elapsedMs / 1000).toFixed(1)}s`);

  console.log('\n—— 可动兵数量（每行动阶段入口） ——');
  for (const name of ['first', 'second'] as Side[]) {
    const s = side[name];
    console.log(`${name === 'first' ? '先手' : '后手'}：均值=${fmt(s.movableSum / Math.max(1, s.entries))} 最大=${s.movableMax}  分布: ${exactHist(s.movableHist, 12)}`);
  }
  console.log('按回合段（均值 先手/后手）：');
  for (let b = 1; b <= 5; b++) {
    const f = side.first.movableByTurn.get(b);
    const sc = side.second.movableByTurn.get(b);
    const fStr = f ? fmt(f.sum / f.n) + `(n=${f.n})` : '—';
    const sStr = sc ? fmt(sc.sum / sc.n) + `(n=${sc.n})` : '—';
    console.log(`  ${BUCKET_LABEL[b].padEnd(5)}: 先手=${fStr}  后手=${sStr}`);
  }

  console.log('\n—— 每可动兵指标（按先手/后手） ——');
  for (const name of ['first', 'second'] as Side[]) {
    const sg = side[name].soldier;
    const tag = name === 'first' ? '[先手]' : '[后手]';
    if (sg.strength.length === 0) {
      console.log(`${tag} 无样本`);
      continue;
    }
    const st = sorted(sg.strength), rc = sorted(sg.reach), lv = sorted(sg.leaves);
    console.log(`${tag} 样本=${sg.strength.length}`);
    console.log(`  兵力：均值=${fmt(mean(st))} 最大=${st[st.length - 1]}  分布: ${rangeHist(sg.strength, 15)}`);
    console.log(`  可达集大小：均值=${fmt(mean(rc))} 最大=${rc[rc.length - 1]} p50=${pct(rc, 0.5)} p95=${pct(rc, 0.95)} p99=${pct(rc, 0.99)}  分布: ${rangeHist(sg.reach, 25)}`);
    console.log(`  操作树叶链数：均值=${fmt(mean(lv))} 最大=${lv[lv.length - 1]} 几何均值=${geoMeanLog2(lv)} p50=${pct(lv, 0.5)} p95=${pct(lv, 0.95)} p99=${pct(lv, 0.99)}  log2桶(桶k=[2^k,2^(k+1))): ${log2Hist(sg.leaves)}`);
  }

  console.log('\n—— 可达集/叶链数 × 兵力 交叉（均值） ——');
  for (const name of ['first', 'second'] as Side[]) {
    const sg = side[name].soldier;
    const tag = name === 'first' ? '先手' : '后手';
    const rows = [...sg.cross.entries()].sort((a, b) => a[0] - b[0]);
    if (rows.length === 0) continue;
    const shown = rows.slice(0, 25);
    const rest = rows.slice(25);
    const restN = rest.reduce((a, [, c]) => a + c.n, 0);
    const restR = rest.reduce((a, [, c]) => a + c.reachSum, 0);
    const restL = rest.reduce((a, [, c]) => a + c.leavesSum, 0);
    console.log(`[${tag}] 兵力  n      可达均值  叶链均值`);
    for (const [k, c] of shown) {
      console.log(`  ${String(k).padStart(4)}  ${String(c.n).padStart(6)}  ${fmt(c.reachSum / c.n).padStart(8)}  ${fmt(c.leavesSum / c.n).padStart(8)}`);
    }
    if (restN > 0) console.log(`  ${'25+'.padStart(4)}  ${String(restN).padStart(6)}  ${fmt(restR / restN).padStart(8)}  ${fmt(restL / restN).padStart(8)}`);
  }

  console.log('\n—— 地图大小 ——');
  for (const [k, entries] of [...acc.mapSizeEntries.entries()].sort()) {
    console.log(`  ${k}: 局数=${acc.mapSizeGames.get(k)} 入口=${entries}`);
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
  console.log(`[measure] 局数=${files.length} from game-${String(FROM).padStart(6, '0')} logsDir=${logsDir}`);
  const acc = newAcc();
  const out = createWriteStream(outPath, { flags: 'w' });
  const t0 = Date.now();
  let done = 0;
  for (const { f, n } of files) {
    runGame(readFileSync(path.join(logsDir, f), 'utf8'), acc, out);
    if (++done % 100 === 0) console.log(`[measure] ${done}/${files.length} (game-${String(n).padStart(6, '0')})`);
  }
  out.end();
  console.log(`[measure] 完成 ${done} 局，明细 → ${outPath}`);
  report(acc, Date.now() - t0);
}

main();
