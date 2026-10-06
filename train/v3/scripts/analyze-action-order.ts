// analyze-action-order.ts — 诊断：v1 对局行动阶段内相邻动作对的可交换性测量
//
// 对每个 ACTION 阶段连续移动段（burst），把相邻动作对交换后重放：
//   - commute     ：交换后全部合法且终局面相同 → 该对可交换（排列冗余）
//   - illegalSwap ：交换后某个动作被拒 → 硬依赖（前置条件/占位/自动跳过）
//   - sensitive   ：交换后合法但终局面不同 → 顺序敏感（连断级联/兵力变化）
// 另对全部相邻对可交换的 burst 做「按 from 索引排序」的规范序检验。
//
// 用法：npx tsx v3/scripts/analyze-action-order.ts [--games 500] [--tail-ratio 0.6]
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { applyIntent, initState, neighborsOf } from '@dl/shared';
import type { GameState, PlayerIntent } from '@dl/shared';
import { parseLogText } from '../lib/logparse.js';
import { TRAIN_ROOT } from '../lib/paths.js';

function get(key: string): string | undefined {
  const i = process.argv.indexOf(`--${key}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const srcDir = path.join(TRAIN_ROOT, 'v1', 'runs', 'logs');
const GAMES = Number(get('games') ?? '500');
const TAIL_RATIO = Number(get('tail-ratio') ?? '0.6');

function stateEqual(a: GameState, b: GameState): boolean {
  if (a.turn !== b.turn || a.currentSeat !== b.currentSeat || a.phase !== b.phase) return false;
  if (a.finished !== b.finished || a.winningTeam !== b.winningTeam) return false;
  if (JSON.stringify(a.winners) !== JSON.stringify(b.winners)) return false;
  if (a.forces.length !== b.forces.length) return false;
  for (let i = 0; i < a.forces.length; i++) {
    const fa = a.forces[i];
    const fb = b.forces[i];
    if (
      fa.seat !== fb.seat || fa.team !== fb.team || fa.exists !== fb.exists ||
      fa.alive !== fb.alive || fa.points !== fb.points
    ) return false;
  }
  if (a.tiles.length !== b.tiles.length) return false;
  for (let i = 0; i < a.tiles.length; i++) {
    const sa = a.tiles[i].soldier;
    const sb = b.tiles[i].soldier;
    if (sa === null || sb === null) {
      if (sa !== sb) return false;
      continue;
    }
    if (
      sa.owner !== sb.owner || sa.strength !== sb.strength || sa.isLinked !== sb.isLinked ||
      sa.hasMovement !== sb.hasMovement || sa.counter !== sb.counter
    ) return false;
  }
  return true;
}

/** 从 start 依序应用 moves；任一被拒返回 { null, reason } */
function applyBurst(start: GameState, moves: PlayerIntent[]): { state: GameState | null; reason: string; rejectIdx: number } {
  let state = start;
  for (let i = 0; i < moves.length; i++) {
    const r = applyIntent(state, { actor: { kind: 'PLAYER', seat: state.currentSeat }, intent: moves[i] });
    if (!r.ok) return { state: null, reason: r.reason, rejectIdx: i };
    state = r.state;
  }
  return { state, reason: 'ok', rejectIdx: -1 };
}

interface BurstRec {
  start: GameState;
  intents: PlayerIntent[];
  geo: { rows: number; columns: number; cylindrical: boolean };
}

const bursts: BurstRec[] = [];
let totalIntents = 0;

function collectGame(text: string): void {
  const parsed = parseLogText(text);
  if (!parsed) return;
  const { start, intents } = parsed;
  let state = initState({
    map: start.map,
    seatAssignments: start.seatAssignments,
    timeSettings: start.timeSettings,
    seed: start.seed,
  }).state;

  let cur: PlayerIntent[] = [];
  let curStart: GameState | null = null;
  const flush = () => {
    if (cur.length >= 2 && curStart) {
      bursts.push({ start: curStart, intents: cur, geo: { rows: state.rows, columns: state.columns, cylindrical: state.cylindrical } });
    }
    cur = [];
    curStart = null;
  };
  for (const item of intents) {
    const isActionMove =
      state.phase === 'ACTION' &&
      item.fromSeat === state.currentSeat &&
      (item.intent.intentType === 'MOVE' || item.intent.intentType === 'ATTACK');
    if (isActionMove) {
      if (cur.length === 0) curStart = state;
      cur.push(item.intent);
    } else {
      flush();
    }
    totalIntents++;
    const r = applyIntent(state, { actor: { kind: 'PLAYER', seat: item.fromSeat }, intent: item.intent });
    if (r.ok) state = r.state;
  }
  flush();
}

const files = readdirSync(srcDir).filter((f) => f.endsWith('.jsonl')).sort();
const n = Math.max(1, Math.floor(files.length * TAIL_RATIO));
const tail = files.slice(-n, files.length); // 尾部高质量对局
const picked = tail.slice(-GAMES);
if (!existsSync(srcDir)) throw new Error(`v1 日志目录不存在：${srcDir}`);
for (const f of picked) {
  collectGame(readFileSync(path.join(srcDir, f), 'utf8'));
}

// ---- 统计 ----
const PAIRS_TOTAL = { commute: 0, illegalSwap: 0, sensitive: 0 };
const PAIRS_REASON = { commute_shared: 0, commute_adjacent: 0, commute_far: 0,
                       illegalSwap_shared: 0, illegalSwap_adjacent: 0, illegalSwap_far: 0,
                       sensitive_shared: 0, sensitive_adjacent: 0, sensitive_far: 0 };
const ILLEGAL_REJECT = new Map<string, number>();
const SHARED_SUBTYPE = { chain: 0, vacate: 0, otherShared: 0 };
let burstsMulti = 0;
let burstsFullyCommute = 0;
let burstsCanonicalOk = 0;
let burstsCanonicalFail = 0;
let totalPairs = 0;
let totalMoves = 0;

for (const b of bursts) {
  totalMoves += b.intents.length;
  if (b.intents.length < 2) continue;
  burstsMulti++;
  const normal = applyBurst(b.start, b.intents).state!;
  const nbs = (t: number) => neighborsOf(t, b.geo);
  let allCommute = true;
  for (let i = 0; i + 1 < b.intents.length; i++) {
    totalPairs++;
    const A = b.intents[i];
    const B = b.intents[i + 1];
    const tilesA = [A.from!, A.to!];
    const tilesB = [B.from!, B.to!];
    const shared = tilesA.some((t) => tilesB.includes(t));
    const adjacent =
      !shared && tilesA.some((t) => tilesB.some((u) => nbs(t).includes(u)));
    const reason = shared ? 'shared' : adjacent ? 'adjacent' : 'far';
    if (shared) {
      if (A.to === B.from) SHARED_SUBTYPE.chain++;
      else if (A.from === B.to) SHARED_SUBTYPE.vacate++;
      else SHARED_SUBTYPE.otherShared++;
    }

    const swapped = [...b.intents.slice(0, i), B, A, ...b.intents.slice(i + 2)];
    const rs = applyBurst(b.start, swapped);
    let kind: 'commute' | 'illegalSwap' | 'sensitive';
    if (rs.state === null) {
      kind = 'illegalSwap';
      ILLEGAL_REJECT.set(rs.reason, (ILLEGAL_REJECT.get(rs.reason) ?? 0) + 1);
    } else if (stateEqual(rs.state, normal)) kind = 'commute';
    else kind = 'sensitive';
    PAIRS_TOTAL[kind]++;
    PAIRS_REASON[`${kind}_${reason}`]++;
    if (kind !== 'commute') allCommute = false;
  }
  if (allCommute) {
    burstsFullyCommute++;
    // 规范序检验：按 from 索引（次按 to）排序重放
    const sorted = [...b.intents].sort((x, y) => x.from! - y.from! || x.to! - y.to!);
    const rs = applyBurst(b.start, sorted);
    if (rs.state !== null && stateEqual(rs.state, normal)) burstsCanonicalOk++;
    else burstsCanonicalFail++;
  }
}

console.log(`对局数 ${picked.length}，ACTION 意图总数 ${totalIntents}`);
console.log(`行动段 burst 总数 ${bursts.length}（≥2 步 ${burstsMulti}），总步数 ${totalMoves}`);
console.log('');
console.log(`相邻动作对：${totalPairs}`);
for (const k of ['commute', 'illegalSwap', 'sensitive'] as const) {
  const c = PAIRS_TOTAL[k];
  console.log(`  ${k.padEnd(11)} ${c} (${(100 * c / totalPairs).toFixed(1)}%)   ` +
    `shared ${PAIRS_REASON[`${k}_shared`]} / adjacent ${PAIRS_REASON[`${k}_adjacent`]} / far ${PAIRS_REASON[`${k}_far`]}`);
}
if (ILLEGAL_REJECT.size > 0) {
  console.log('  非法交换的拒绝原因分布：');
  const tot = [...ILLEGAL_REJECT.values()].reduce((a, b) => a + b, 0);
  for (const [k, v] of [...ILLEGAL_REJECT.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`    ${k.padEnd(16)} ${v} (${(100 * v / tot).toFixed(1)}%)`);
  }
}
console.log(`共享地块对子类型：同一兵连续爬行(A.to==B.from) ${SHARED_SUBTYPE.chain} / 换兵占位(A.from==B.to) ${SHARED_SUBTYPE.vacate} / 其他 ${SHARED_SUBTYPE.otherShared}`);
console.log('');
console.log(`≥2 步 burst 中全部相邻对可交换（整段可任意排序）：${burstsFullyCommute} / ${burstsMulti} (${(100 * burstsFullyCommute / burstsMulti).toFixed(1)}%)`);
if (burstsFullyCommute > 0) {
  console.log(`  其中按 from 索引规范序重放仍得同一终局面：${burstsCanonicalOk}，失败 ${burstsCanonicalFail}`);
}
