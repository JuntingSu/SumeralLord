// measure-action-phase-threat.ts — 只读统计：重放对局日志，在每个行动阶段入口（ACTION 相位起点）度量
//   a. turn / 先手后手  b. 周围存在"兵力 > 自身兵力"的敌兵/野生兵的可动连兵数量
//   c. 可动连兵数量  d. b/c  e. 棋盘长*宽（面积）  f. b/e
//
// 口径：
//   - 可动连兵 = isLinked && hasMovement && strength > 1（reducer hasMovableSoldier 中连兵部分；兵力 1 连兵不可行动）。
//   - 周围 = 六邻格。敌兵 = 其他势力兵；野生兵 = TILE_OWNER.WILD；阻挡兵(255)不计（讨论稿02 ％１.１ 同口径）。
//   - "兵力大于"按字面：敌/野兵 strength > 连兵 strength（注意：％１.１ 用的是"进攻力 power = 兵力−1"口径，
//     即敌兵力 ≥ 自身兵力即算；本脚本按用户字面口径，若需切换只改一处比较符）。
//
// 输出：逐阶段明细 JSONL（outPath）+ 控制台聚合报告（按先手/后手分组）。
// 用法：npx tsx il-ppo/scripts/measure-action-phase-threat.ts [logsDir] [from] [games] [outPath]
import { createWriteStream, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyIntent, initState, neighborsOf, TILE_OWNER } from '@dl/shared';
import type { BoardGeometry, GameState } from '@dl/shared';
import { parseLogText } from '../env/env.js';

const TRAIN_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LOGS_DEFAULT = path.join(TRAIN_ROOT, 'v1', 'runs', 'logs-v45v65-argmax');
const OUT_DEFAULT = path.join(TRAIN_ROOT, 'il-ppo', 'runs', 'action-phase-threat.jsonl');

const arg = (i: number, dflt: string): string => (process.argv[i] && process.argv[i].length > 0 ? process.argv[i] : dflt);
const logsDir = arg(2, LOGS_DEFAULT);
const FROM = Number(arg(3, '0'));
const GAMES = Number(arg(4, 'Infinity'));
const outPath = arg(5, OUT_DEFAULT);

// ---------- 聚合器 ----------

type Side = 'first' | 'second';

interface SideAgg {
  entries: number;
  cSum: number;
  cMax: number;
  cHist: Map<number, number>;
  cByTurn: Map<number, { n: number; sum: number }>;
  bSum: number;
  bMax: number;
  bHist: Map<number, number>;
  bByTurn: Map<number, { n: number; sum: number }>;
  /** d = b/c（仅 c>0 入口） */
  dVals: number[];
  cZero: number;
  /** f = b/面积 */
  fVals: number[];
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
  /** `${rows}x${columns}` → 局数/入口数/可动连兵和/受威胁和 */
  board: Map<string, { games: number; entries: number; cSum: number; bSum: number }>;
}

function newSideAgg(): SideAgg {
  return {
    entries: 0, cSum: 0, cMax: 0, cHist: new Map(), cByTurn: new Map(),
    bSum: 0, bMax: 0, bHist: new Map(), bByTurn: new Map(),
    dVals: [], cZero: 0, fVals: [],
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

/** 邻格是否存在"兵力 > 自身兵力"的敌兵/野生兵（阻挡兵不计） */
function hasThreatNeighbor(state: GameState, neighbors: number[][], tile: number, seat: number, strength: number): boolean {
  for (const nb of neighbors[tile]) {
    const s = state.tiles[nb].soldier;
    if (!s) continue;
    if (s.owner === seat) continue; // 己方兵不算敌/野
    if (s.owner === TILE_OWNER.BLOCKER) continue; // 阻挡兵不算
    if (s.strength > strength) return true; // 敌兵 / 野生兵（其余中立 owner 均非己方势力）
  }
  return false;
}

function emitEntry(
  state: GameState, gameId: string, startSeat: number, neighbors: number[][],
  out: ReturnType<typeof createWriteStream>, acc: Acc, zeroLen: boolean,
): void {
  const seat = state.currentSeat;
  let b = 0;
  let c = 0;
  for (let i = 0; i < state.tiles.length; i++) {
    const s = state.tiles[i].soldier;
    if (!s || s.owner !== seat || !s.isLinked || !s.hasMovement || s.strength <= 1) continue;
    c++;
    if (hasThreatNeighbor(state, neighbors, i, seat, s.strength)) b++;
  }
  const area = state.rows * state.columns;
  const d = c > 0 ? b / c : null;
  const f = b / area;
  out.write(
    JSON.stringify({
      game: gameId, turn: state.turn, seat, first: seat === startSeat, zeroLen,
      rows: state.rows, columns: state.columns, area, b, c, d, f,
    }) + '\n',
  );

  acc.entries++;
  if (zeroLen) acc.zeroLen++;
  const side: Side = seat === startSeat ? 'first' : 'second';
  const s = acc.side[side];
  s.entries++;
  s.cSum += c;
  s.cMax = Math.max(s.cMax, c);
  bump(s.cHist, c);
  s.bSum += b;
  s.bMax = Math.max(s.bMax, b);
  bump(s.bHist, b);
  const tb = turnBucket(state.turn);
  const cb = s.cByTurn.get(tb) ?? { n: 0, sum: 0 };
  cb.n++;
  cb.sum += c;
  s.cByTurn.set(tb, cb);
  const bb = s.bByTurn.get(tb) ?? { n: 0, sum: 0 };
  bb.n++;
  bb.sum += b;
  s.bByTurn.set(tb, bb);
  if (c > 0) s.dVals.push(d!);
  else s.cZero++;
  s.fVals.push(f);
  const sizeKey = `${state.rows}x${state.columns}`;
  const bd = acc.board.get(sizeKey) ?? { games: 0, entries: 0, cSum: 0, bSum: 0 };
  bd.entries++;
  bd.cSum += c;
  bd.bSum += b;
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
  const neighbors = Array.from({ length: state.tiles.length }, (_, i) => neighborsOf(i, geo));
  const startSeat = state.currentSeat;
  const sizeKey = `${state.rows}x${state.columns}`;

  let lastKey = '';
  let maxTurn = state.turn;
  for (const it of parsed.intents) {
    const key = `${state.turn}|${state.currentSeat}`;
    if (key !== lastKey) {
      // 新 (turn, seat) 的第一条意图：ACTION → 正常入口；其他相位（ADD_POINT）→ 零长行动阶段（自动跳过）
      emitEntry(state, gameId, startSeat, neighbors, out, acc, state.phase !== 'ACTION');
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
/** 比例分桶（百分比，10% 宽） */
function ratioHist(vals: number[]): string {
  const m = new Map<string, number>();
  for (const v of vals) {
    const p = Math.min(100, Math.floor(v * 1000) / 10);
    const lo = Math.floor(p / 10) * 10;
    m.set(`${lo}%`, (m.get(`${lo}%`) ?? 0) + 1);
  }
  return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0], 'en', { numeric: true })).map(([k, v]) => `${k}:${v}`).join(' ');
}

function report(acc: Acc, elapsedMs: number): void {
  const fmt = (x: number): string => (Number.isNaN(x) ? 'n/a' : x.toFixed(2));
  const { side } = acc;
  console.log('\n==================== 受威胁可动连兵统计 ====================');
  console.log(`目录=${logsDir}`);
  console.log(`局数=${acc.games}（解析失败=${acc.parseFail}）  意图=${acc.intents}（接受=${acc.ok} 拒绝=${acc.rejected}）`);
  console.log(`行动阶段入口=${acc.entries}（先手=${side.first.entries} 后手=${side.second.entries} 零长=${acc.zeroLen}）`);
  console.log(`终局胜方校验：一致=${acc.winnerChecked - acc.winnerMismatch}/${acc.winnerChecked} 不一致=${acc.winnerMismatch}${acc.winnerMismatch > 0 ? ' ★重放与日志分歧★' : ''}`);
  const turns = sorted(acc.turnsPerGame);
  console.log(`每局回合数：均值=${fmt(mean(turns))} 最大=${turns.length > 0 ? turns[turns.length - 1] : 'n/a'}  耗时=${(elapsedMs / 1000).toFixed(1)}s`);

  console.log('\n—— c 可动连兵数量（每行动阶段入口） ——');
  for (const name of ['first', 'second'] as Side[]) {
    const s = side[name];
    console.log(`${name === 'first' ? '先手' : '后手'}：均值=${fmt(s.cSum / Math.max(1, s.entries))} 最大=${s.cMax}  分布: ${exactHist(s.cHist, 12)}`);
  }
  console.log('按回合段（均值 先手/后手）：');
  for (let b = 1; b <= 5; b++) {
    const f = side.first.cByTurn.get(b);
    const sc = side.second.cByTurn.get(b);
    const fStr = f ? fmt(f.sum / f.n) + `(n=${f.n})` : '—';
    const sStr = sc ? fmt(sc.sum / sc.n) + `(n=${sc.n})` : '—';
    console.log(`  ${BUCKET_LABEL[b].padEnd(5)}: 先手=${fStr}  后手=${sStr}`);
  }

  console.log('\n—— b 周围存在"兵力>自身"的敌兵/野生兵的可动连兵数量 ——');
  for (const name of ['first', 'second'] as Side[]) {
    const s = side[name];
    console.log(`${name === 'first' ? '先手' : '后手'}：均值=${fmt(s.bSum / Math.max(1, s.entries))} 最大=${s.bMax}  分布: ${exactHist(s.bHist, 8)}`);
  }
  console.log('按回合段（均值 先手/后手）：');
  for (let b = 1; b <= 5; b++) {
    const f = side.first.bByTurn.get(b);
    const sc = side.second.bByTurn.get(b);
    const fStr = f ? fmt(f.sum / f.n) + `(n=${f.n})` : '—';
    const sStr = sc ? fmt(sc.sum / sc.n) + `(n=${sc.n})` : '—';
    console.log(`  ${BUCKET_LABEL[b].padEnd(5)}: 先手=${fStr}  后手=${sStr}`);
  }

  console.log('\n—— d = b/c（仅 c>0 的入口） ——');
  for (const name of ['first', 'second'] as Side[]) {
    const s = side[name];
    const tag = name === 'first' ? '先手' : '后手';
    if (s.dVals.length === 0) {
      console.log(`${tag}：无样本`);
      continue;
    }
    const dv = sorted(s.dVals);
    console.log(`${tag}：均值=${fmt(mean(dv))} p50=${fmt(pct(dv, 0.5))} p95=${fmt(pct(dv, 0.95))} p99=${fmt(pct(dv, 0.99))}  分布: ${ratioHist(dv)}`);
    console.log(`  （c=0 入口：${s.cZero} 个，占比 ${fmt((s.cZero / Math.max(1, s.entries)) * 100)}%）`);
  }

  console.log('\n—— f = b / (长*宽) ——');
  for (const name of ['first', 'second'] as Side[]) {
    const s = side[name];
    const tag = name === 'first' ? '先手' : '后手';
    if (s.fVals.length === 0) {
      console.log(`${tag}：无样本`);
      continue;
    }
    const fv = sorted(s.fVals);
    console.log(`${tag}：均值=${fmt(mean(fv))} p50=${fmt(pct(fv, 0.5))} p95=${fmt(pct(fv, 0.95))} p99=${fmt(pct(fv, 0.99))} 最大=${fmt(fv[fv.length - 1])}（×1000=${fmt(mean(fv) * 1000)}‰）`);
  }

  console.log('\n—— 棋盘大小（长 x 宽，面积） ——');
  for (const [k, bd] of [...acc.board.entries()].sort((a, b) => a[0].localeCompare(b[0], 'en', { numeric: true }))) {
    const [r, c] = k.split('x').map(Number);
    console.log(`  ${k} (面积${r * c}): 局数=${bd.games} 入口=${bd.entries}  c均值=${fmt(bd.cSum / Math.max(1, bd.entries))}  b均值=${fmt(bd.bSum / Math.max(1, bd.entries))}`);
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
  console.log(`[threat] 局数=${files.length} from game-${String(FROM).padStart(6, '0')} logsDir=${logsDir}`);
  const acc = newAcc();
  const out = createWriteStream(outPath, { flags: 'w' });
  const t0 = Date.now();
  let done = 0;
  for (const { f, n } of files) {
    runGame(readFileSync(path.join(logsDir, f), 'utf8'), acc, out);
    if (++done % 100 === 0) console.log(`[threat] ${done}/${files.length} (game-${String(n).padStart(6, '0')})`);
  }
  out.end();
  console.log(`[threat] 完成 ${done} 局，明细 → ${outPath}`);
  report(acc, Date.now() - t0);
}

main();
