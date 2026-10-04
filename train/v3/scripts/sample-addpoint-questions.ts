// sample-addpoint-questions.ts — v3 阶段 1 数据采样（一次性脚本）
//
// 从 v1 自对弈日志（train/v1/runs/logs/game-*.jsonl）抽取"每个势力行动阶段结束时"的局面，
// 生成加点示范题（无答案，unlabeled），供人类在判题工作台（v3/human）标注后进入预训练。
//
// 题目局面 = 行动阶段结束、即将进入加点阶段的时刻：
//   情形 A（常规）：该势力显式 SWITCH_PHASE 或行动后 autoSkip 进入 ADD_POINT —— 捕获 ACTION 末局面；
//   情形 B（开局跳过）：上一势力结束回合后，新势力行动被 autoSkip（仅剩兵力 1 连兵）——
//   捕获进入 ADD_POINT 的局面（phase='ADD_POINT'，工作台直接使用）。
// 过滤：进入加点时点数 > 0 且该势力存在连兵（无连兵/无点数的局面没有示范操作空间）。
//
// 分层采样（开局/中盘/残局 × 双座次，6 桶配额）+ 每文件上限（多地图覆盖），
// 默认取 v1 日志尾部 60% 高质量对局（v65 收敛后），见 v3/docs/设计备忘 §1.2。
//
// 用法：npx tsx v3/scripts/sample-addpoint-questions.ts [--count 300] [--tail-count 3000 | --tail-ratio 0.6]
//       [--max-per-game 2] [--out <dir>] [--seed <n>]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyIntent, initState } from '@dl/shared';
import type { GameStartMsg, GameState, PlayerIntent } from '@dl/shared';

const V3_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const V1_LOGS = path.join(V3_ROOT, '..', 'v1', 'runs', 'logs');
const DEFAULT_OUT = path.join(V3_ROOT, 'human', 'data', 'addpoint', 'unlabeled');

function arg(name: string, def: string): string {
  const i = process.argv.indexOf(name);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
}
const COUNT = parseInt(arg('--count', '300'), 10);
/** 取最近 N 局（0 = 不指定，回退 --tail-ratio） */
const TAIL_COUNT = parseInt(arg('--tail-count', '0'), 10);
const TAIL_RATIO = parseFloat(arg('--tail-ratio', '0.6'));
const MAX_PER_GAME = parseInt(arg('--max-per-game', '2'), 10);
const SEED = parseInt(arg('--seed', String(Date.now() % 1_000_000)), 10);
const OUT_DIR = path.resolve(arg('--out', DEFAULT_OUT));

// ---------- 日志解析与重放 ----------

interface ReplayIntent {
  intent: PlayerIntent;
  fromSeat: number;
}

function parseLog(text: string): { start: GameStartMsg; intents: ReplayIntent[] } | null {
  const lines = text.split('\n').filter((l) => l.trim().length > 0);
  if (lines.length === 0) return null;
  let start: GameStartMsg | null = null;
  const intents: ReplayIntent[] = [];
  lines.forEach((line, i) => {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (i === 0) {
      if (msg.type === 'GAME_START') start = msg as unknown as GameStartMsg;
      return;
    }
    const m = msg as { type?: string; intent?: PlayerIntent; fromSeat?: number };
    if (m.type === 'INTENT_BROADCAST' && m.intent && typeof m.fromSeat === 'number') {
      intents.push({ intent: m.intent, fromSeat: m.fromSeat });
    }
  });
  return start ? { start, intents } : null;
}

function initOf(start: GameStartMsg): GameState {
  return initState({
    map: start.map,
    seatAssignments: start.seatAssignments,
    timeSettings: start.timeSettings,
    seed: start.seed,
  }).state;
}

/** 中盘/残局阈值（与 v1 eval.ts 同口径） */
function phaseThreshold(rows: number, columns: number): number {
  return Math.ceil(Math.log2((rows * columns) / 100)) + 5;
}

type Layer = 'open' | 'mid' | 'late';

function layerOf(turn: number, T: number): Layer {
  const h = Math.ceil(T / 2);
  if (turn <= h) return 'open';
  if (turn < T) return 'mid';
  return 'late';
}

// ---------- 候选采集 ----------

interface Candidate {
  file: string;
  gameId: string;
  mapId: string;
  /** 触发相位跃迁的意图应用后的事件号（= 意图序号 + 1；0 = initState 即加点阶段，理论不发生） */
  eventId: number;
  turn: number;
  seat: number;
  layer: Layer;
  /** 题目局面所处相位（'ACTION' = 情形 A，需工作台演算进加点；'ADD_POINT' = 情形 B 直接可用） */
  phase: 'ACTION' | 'ADD_POINT';
  points: number;
}

/** 重放一个日志，收集全部加点示范候选点（不存局面快照，仅元数据） */
function collectCandidates(file: string): Candidate[] {
  const text = fs.readFileSync(file, 'utf8');
  const parsed = parseLog(text);
  if (!parsed) return [];
  const { start, intents } = parsed;
  let cur = initOf(start);
  const T = phaseThreshold(cur.rows, cur.columns);
  const cands: Candidate[] = [];
  const add = (pos: GameState, eventId: number, phase: 'ACTION' | 'ADD_POINT') => {
    if (pos.finished) return;
    const f = pos.forces.find((x) => x.seat === pos.currentSeat);
    if (!f || !f.exists || !f.alive) return;
    if (f.points <= 0) return;
    if (!pos.tiles.some((t) => t.soldier && t.soldier.owner === f.seat && t.soldier.isLinked)) return;
    cands.push({
      file,
      gameId: start.gameId,
      mapId: start.map.id ?? '',
      eventId,
      turn: pos.turn,
      seat: f.seat,
      layer: layerOf(pos.turn, T),
      phase,
      points: f.points,
    });
  };
  for (let i = 0; i < intents.length; i++) {
    const prev = cur;
    const item = intents[i];
    const r = applyIntent(cur, { actor: { kind: 'PLAYER', seat: item.fromSeat }, intent: item.intent });
    if (!r.ok) continue;
    const s = r.state;
    if (s.phase === 'ADD_POINT') {
      if (prev.phase === 'ACTION' && s.currentSeat === prev.currentSeat) {
        add(prev, i + 1, 'ACTION'); // 情形 A：行动阶段正常结束
      } else if (prev.phase === 'ADD_POINT' && s.currentSeat !== prev.currentSeat) {
        add(s, i + 1, 'ADD_POINT'); // 情形 B：新势力行动被 autoSkip
      }
    }
    cur = s;
  }
  return cands;
}

/** 重放日志并提取指定 eventId 处的题目局面（与 collectCandidates 检测逻辑一致） */
function extractPositions(file: string, want: Set<number>): Map<number, GameState> {
  const text = fs.readFileSync(file, 'utf8');
  const parsed = parseLog(text);
  const out = new Map<number, GameState>();
  if (!parsed) return out;
  const { intents } = parsed;
  let cur = initOf(parsed.start);
  for (let i = 0; i < intents.length; i++) {
    const prev = cur;
    const item = intents[i];
    const r = applyIntent(cur, { actor: { kind: 'PLAYER', seat: item.fromSeat }, intent: item.intent });
    if (!r.ok) continue;
    const s = r.state;
    if (s.phase === 'ADD_POINT') {
      if (prev.phase === 'ACTION' && s.currentSeat === prev.currentSeat) {
        if (want.has(i + 1)) out.set(i + 1, prev);
      } else if (prev.phase === 'ADD_POINT' && s.currentSeat !== prev.currentSeat) {
        if (want.has(i + 1)) out.set(i + 1, s);
      }
    }
    cur = s;
  }
  return out;
}

// ---------- 确定性随机（可 --seed 复现） ----------

function mulberry32(a: number): () => number {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(arr: T[], rng: () => number): void {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
}

// ---------- 主流程 ----------

function main(): void {
  const rng = mulberry32(SEED);
  const files = fs
    .readdirSync(V1_LOGS)
    .filter((f) => f.startsWith('game-') && f.endsWith('.jsonl'))
    .sort();
  if (files.length === 0) {
    console.error(`[sample] v1 日志目录为空：${V1_LOGS}`);
    process.exit(1);
  }
  const take =
    TAIL_COUNT > 0
      ? Math.min(TAIL_COUNT, files.length)
      : Math.max(1, Math.floor(files.length * TAIL_RATIO));
  const tailFiles = files.slice(files.length - take);
  console.log(
    `[sample] v1 日志 ${files.length} 个文件，取最近 ${take} 个` +
      (TAIL_COUNT > 0 ? '（--tail-count）' : `（tail-ratio=${TAIL_RATIO}）`),
  );

  // 第一遍：收集全部候选元数据
  let totalCands = 0;
  const all: Candidate[] = [];
  for (const f of tailFiles) {
    const cands = collectCandidates(path.join(V1_LOGS, f));
    all.push(...cands);
    totalCands += cands.length;
  }
  console.log(`[sample] 候选加点局面共 ${totalCands} 个（点数>0 且有连兵）`);
  if (all.length === 0) {
    console.error('[sample] 无候选，退出');
    process.exit(1);
  }

  // 分层抽样：开局/中盘/残局 × 座次 1/2，6 桶轮转公平抽取（每轮每桶各取 1 个，
  // 避免顺序抽取时先抽的桶抢占每文件配额导致后抽桶不足）；每文件最多 maxPerGame。
  const layers: Layer[] = ['open', 'mid', 'late'];
  const seats = [1, 2];
  const buckets = layers.flatMap((layer) =>
    seats.map((seat) => {
      const pool = all.filter((c) => c.layer === layer && c.seat === seat);
      shuffle(pool, rng);
      return { label: `${layer}/${seat}`, pool };
    }),
  );
  const chosen: Candidate[] = [];
  const usedPerFile = new Map<string, number>();
  const idx = buckets.map(() => 0);
  while (chosen.length < COUNT) {
    let progressed = false;
    for (let k = 0; k < buckets.length && chosen.length < COUNT; k++) {
      const b = buckets[k];
      while (idx[k] < b.pool.length) {
        const c = b.pool[idx[k]++];
        const used = usedPerFile.get(c.file) ?? 0;
        if (used >= MAX_PER_GAME) continue;
        chosen.push(c);
        usedPerFile.set(c.file, used + 1);
        progressed = true;
        break;
      }
    }
    if (!progressed) break; // 全部桶耗尽（各桶可选项或文件配额用尽）
  }
  const stats = new Map<string, number>();
  for (const c of chosen) stats.set(`${c.layer}/${c.seat}`, (stats.get(`${c.layer}/${c.seat}`) ?? 0) + 1);
  console.log(`[sample] 抽样 ${chosen.length} 个：${[...stats.entries()].map(([k, v]) => `${k}=${v}`).join(' ')}`);

  // 第二遍：按文件提取选中候选的题目局面快照并落盘
  const byFile = new Map<string, Candidate[]>();
  for (const c of chosen) {
    const arr = byFile.get(c.file) ?? [];
    arr.push(c);
    byFile.set(c.file, arr);
  }
  fs.mkdirSync(OUT_DIR, { recursive: true });
  let seq = 0;
  let written = 0;
  for (const [file, cands] of byFile) {
    const want = new Set(cands.map((c) => c.eventId));
    const positions = extractPositions(file, want);
    for (const c of cands) {
      const pos = positions.get(c.eventId);
      if (!pos) {
        console.warn(`[sample] 警告：${path.basename(file)} eventId=${c.eventId} 局面提取失败，跳过`);
        continue;
      }
      seq += 1;
      const q = {
        id: `addpoint-${String(seq).padStart(6, '0')}`,
        kind: 'addpoint',
        createdAt: new Date().toISOString(),
        sourceGameId: c.gameId,
        sourceFile: path.basename(file),
        eventId: c.eventId,
        turn: c.turn,
        seat: c.seat,
        points: c.points,
        phase: c.phase,
        position: pos,
        endPosition: null,
        addpointPlan: [],
      };
      const out = path.join(OUT_DIR, `${q.id}.json`);
      fs.writeFileSync(out, JSON.stringify(q, null, 2));
      written += 1;
    }
  }
  console.log(`[sample] 完成：${written} 道加点示范题 → ${OUT_DIR}`);
  const points = chosen.map((c) => c.points).sort((a, b) => a - b);
  const sum = points.reduce((a, b) => a + b, 0);
  console.log(
    `[sample] 点数分布：min=${points[0]} p25=${points[Math.floor(points.length * 0.25)]} ` +
      `p50=${points[Math.floor(points.length * 0.5)]} p75=${points[Math.floor(points.length * 0.75)]} max=${points[points.length - 1]} avg=${(sum / points.length).toFixed(1)}`,
  );
  const filesUsed = new Set(chosen.map((c) => c.file)).size;
  console.log(`[sample] 覆盖对局文件 ${filesUsed} 个（--seed ${SEED} 可复现）`);
}

main();
