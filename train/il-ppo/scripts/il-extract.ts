// il-extract.ts — IL 数据管线：v1 对局日志 → il-ppo 观测+标签二进制 cache（文档 §6 IL 管线）
//
// 流程（每局）：
//   GAME_START → initState → 逐条意图：
//     ① 决策点观测（tensorizer，候选标签优先排序）
//     ② 标签映射：MOVE/ATTACK → gate=ACT + 候选指针；ADD_POINT → gate=ACT + 连兵候选 + amount bin；
//        SWITCH_PHASE → gate=SWITCH（reducer 自动切换无监督，无意图不产样本）
//     ③ applyIntent（被拒意图丢弃该拍）
//   cut 段：按阶段边界切（ACTION/ADD_POINT），最小段长 3 由训练侧过滤（segBoundary 标记）。
// 筛选局号 ≥ 4461（game-004461 起，v45~v65 权重段）。
//
// 用法：npx tsx il-ppo/scripts/il-extract.ts [--dir ../v1/runs/logs] [--from 4461] [--out ../runs/il-cache] [--max-games 0]
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { GameState } from '@dl/shared';
import { ILPPOEnv, parseLogText } from '../env/env.js';
import { matchCandidate, amountToBin, enumCandidates } from '../env/tensorizer.js';
import type { QuantizedObs } from '../env/tensorizer.js';
import { clearNetworkCache } from '../env/networks.js';
import {
  BYTES_PER_RECORD,
  RECORDS_PER_FILE,
  IL_CACHE_MAGIC,
  IL_CACHE_VERSION,
  HEADER_BYTES,
  META_DIM,
  META_GATE,
  META_CAND_IDX,
  META_AMOUNT_BIN,
  META_VALID,
  META_SEG_BOUNDARY,
  META_PHASE,
  META_SEAT,
  META_GAE_CUT,
  encodeHeader,
} from '../env/format.js';

function get(key: string): string | undefined {
  const i = process.argv.indexOf(`--${key}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const TRAIN_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ILPPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

const srcDir = get('dir') ?? path.join(TRAIN_ROOT, 'v1', 'runs', 'logs');
const outDir = get('out') ?? path.join(ILPPO_ROOT, 'runs', 'il-cache');
const fromGame = Number(get('from') ?? '4461');
const maxGames = Number(get('max-games') ?? '0');

// ---------- 二进制写入器 ----------

class CacheWriter {
  private buf: Buffer;
  private count = 0;
  private fileIndex = 0;
  private filePath: string;
  private records = 0;

  constructor(private outDir: string) {
    mkdirSync(outDir, { recursive: true });
    this.filePath = path.join(outDir, `il-cache-${String(this.fileIndex).padStart(6, '0')}.bin`);
    this.buf = Buffer.alloc(RECORDS_PER_FILE * BYTES_PER_RECORD);
  }

  append(obs: QuantizedObs, meta: Int16Array): void {
    const off = this.count * BYTES_PER_RECORD;
    let p = off;
    this.buf.set(obs.scalar, p);
    p += obs.scalar.length;
    this.buf.set(obs.force, p);
    p += obs.force.length;
    this.buf.set(obs.net, p);
    p += obs.net.length;
    this.buf.set(obs.spatial, p);
    p += obs.spatial.length;
    this.buf.set(obs.events, p);
    p += obs.events.length;
    this.buf.set(obs.prev, p);
    p += obs.prev.length;
    this.buf.set(obs.cand, p);
    p += obs.cand.length;
    for (let i = 0; i < META_DIM; i++) this.buf.writeInt16LE(meta[i], p + i * 2);
    this.count++;
    this.records++;
    if (this.count >= RECORDS_PER_FILE) this.flushFile();
  }

  private flushFile(): void {
    if (this.count === 0) return;
    const head = encodeHeader({
      version: IL_CACHE_VERSION,
      recordBytes: BYTES_PER_RECORD,
      rows: 0,
      cols: 0,
      records: this.count,
    });
    const tail = Buffer.alloc(4);
    tail.writeUInt32LE(this.count, 0);
    writeFileSync(this.filePath, Buffer.concat([head, this.buf.subarray(0, this.count * BYTES_PER_RECORD), tail]));
    console.log(`[il-extract] 已写 ${this.filePath}（${this.count} 拍）`);
    this.count = 0;
    this.fileIndex++;
    this.filePath = path.join(this.outDir, `il-cache-${String(this.fileIndex).padStart(6, '0')}.bin`);
    this.buf = Buffer.alloc(RECORDS_PER_FILE * BYTES_PER_RECORD);
  }

  finish(): void {
    this.flushFile();
  }
}

// ---------- 单局提取 ----------

interface GameStats {
  gameId: string;
  intents: number;
  samples: number;
  segs: number;
  rejected: number;
  unmatched: number;
  gate: { act: number; sw: number };
  label: { move: number; attack: number; addpt: number; sw: number };
}

function extractGame(text: string, writer: CacheWriter): GameStats | null {
  const parsed = parseLogText(text);
  if (!parsed) return null;
  const env = ILPPOEnv.fromParsed(parsed);
  const stats: GameStats = {
    gameId: parsed.start.gameId ?? '?',
    intents: parsed.intents.length,
    samples: 0,
    segs: 0,
    rejected: 0,
    unmatched: 0,
    gate: { act: 0, sw: 0 },
    label: { move: 0, attack: 0, addpt: 0, sw: 0 },
  };
  let pendingBoundary = true; // 每局第一拍也是段起点
  let inSegment = false;

  for (const item of parsed.intents) {
    const phase = env.state.phase;
    const isDecision = phase === 'ACTION' || phase === 'ADD_POINT';
    if (!isDecision) {
      env.step(item.intent, item.fromSeat);
      continue;
    }
    // 决策点：标签映射（标签优先排序，§2.2）
    const intent = item.intent;
    const all = enumCandidates(env.state, env.geo);
    let labelIdx = -1;
    let isSwitch = false;
    if (intent.intentType === 'SWITCH_PHASE') {
      isSwitch = true;
    } else {
      labelIdx = matchCandidate(all, intent);
      if (labelIdx < 0) {
        // 标签不在候选集 → 跳过该拍（设计文档 §2.2，2026-10-08 修订）
        stats.unmatched++;
        env.step(intent, item.fromSeat);
        if (env.state.phase !== phase) pendingBoundary = true;
        continue;
      }
      if (labelIdx > 0) {
        const [tag] = all.splice(labelIdx, 1);
        all.unshift(tag);
        labelIdx = 0;
      }
    }
    const view = env.observe(all);

    // 段边界（阶段切换；每局第一拍强制）
    const segBoundary = pendingBoundary;
    pendingBoundary = false;
    if (segBoundary && inSegment) stats.segs++;
    inSegment = true;

    // 元数据
    const meta = new Int16Array(META_DIM);
    meta[META_PHASE] = phase === 'ACTION' ? 0 : 1;
    meta[META_SEAT] = item.fromSeat;
    meta[META_SEG_BOUNDARY] = segBoundary ? 1 : 0;
    meta[META_GAE_CUT] = 0; // IL 无事件切口（§5.2 切口仅 PPO 阶段）
    if (isSwitch) {
      meta[META_GATE] = 1; // SWITCH
      meta[META_CAND_IDX] = 0;
      meta[META_AMOUNT_BIN] = 0;
      meta[META_VALID] = 1;
      stats.gate.sw++;
      stats.label.sw++;
    } else if (intent.intentType === 'ADD_POINT') {
      meta[META_GATE] = 0;
      meta[META_CAND_IDX] = labelIdx >= 0 ? labelIdx : 0;
      const pointsLeft = env.state.forces.find((f) => f.seat === env.state.currentSeat)?.points ?? 0;
      meta[META_AMOUNT_BIN] = amountToBin(intent.amount, pointsLeft);
      meta[META_VALID] = 1;
      stats.gate.act++;
      stats.label.addpt++;
    } else {
      // MOVE / ATTACK
      meta[META_GATE] = 0;
      meta[META_CAND_IDX] = labelIdx >= 0 ? labelIdx : 0;
      meta[META_AMOUNT_BIN] = 0;
      meta[META_VALID] = 1;
      stats.gate.act++;
      if (intent.intentType === 'MOVE') stats.label.move++;
      else stats.label.attack++;
    }

    // 应用意图；被拒 → 丢弃该拍（v1 日志理论上全部接受，防御性处理）
    const chain = env.step(intent, item.fromSeat);
    if (chain.length === 0) {
      stats.rejected++;
      continue;
    }
    writer.append(view.obs, meta);
    stats.samples++;
    if (env.state.phase !== phase) pendingBoundary = true;
  }
  if (inSegment) stats.segs++;
  return stats;
}

// ---------- 主流程 ----------

function main(): void {
  if (!existsSync(srcDir)) throw new Error(`日志目录不存在: ${srcDir}`);
  const files = readdirSync(srcDir)
    .filter((f) => /^game-(\d+)\.jsonl$/.test(f))
    .map((f) => {
      const n = parseInt(f.match(/^game-(\d+)/)![1], 10);
      return { f, n };
    })
    .filter((x) => x.n >= fromGame)
    .sort((a, b) => a.n - b.n);
  console.log(`[il-extract] 数据源 ${srcDir}，筛选 game-${String(fromGame).padStart(6, '0')}+，共 ${files.length} 局`);

  const writer = new CacheWriter(outDir);
  let totalSamples = 0;
  let totalIntents = 0;
  let totalRejected = 0;
  let totalUnmatched = 0;
  let totalSegs = 0;
  const gateSum = { act: 0, sw: 0 };
  const labelSum = { move: 0, attack: 0, addpt: 0, sw: 0 };
  const t0 = Date.now();

  const n = maxGames > 0 ? Math.min(maxGames, files.length) : files.length;
  for (let i = 0; i < n; i++) {
    const { f, n: gameNo } = files[i];
    const text = readFileSync(path.join(srcDir, f), 'utf8');
    const st = extractGame(text, writer);
    if (!st) continue;
    totalIntents += st.intents;
    totalSamples += st.samples;
    totalRejected += st.rejected;
    totalUnmatched += st.unmatched;
    totalSegs += st.segs;
    gateSum.act += st.gate.act;
    gateSum.sw += st.gate.sw;
    labelSum.move += st.label.move;
    labelSum.attack += st.label.attack;
    labelSum.addpt += st.label.addpt;
    labelSum.sw += st.label.sw;
    if (i % 25 === 0 || i === n - 1) {
      const el = ((Date.now() - t0) / 1000).toFixed(0);
      console.log(
        `[il-extract] ${i + 1}/${n} 局 (game-${String(gameNo).padStart(6, '0')}) 样本=${totalSamples} 段=${totalSegs} 拒绝=${totalRejected} 未匹配=${totalUnmatched} 耗时=${el}s`,
      );
    }
  }
  writer.finish();

  const el = ((Date.now() - t0) / 1000).toFixed(0);
  console.log('==================== IL 提取完成 ====================');
  console.log(`局数=${n} 意图=${totalIntents} 样本=${totalSamples} 段=${totalSegs} 拒绝=${totalRejected} 未匹配=${totalUnmatched}`);
  console.log(`gate 标签: ACT=${gateSum.act} SWITCH=${gateSum.sw}`);
  console.log(`动作标签: MOVE=${labelSum.move} ATTACK=${labelSum.attack} ADD_POINT=${labelSum.addpt} SWITCH=${labelSum.sw}`);
  console.log(`标签匹配率: ${((totalSamples - totalUnmatched) / Math.max(1, totalSamples)).toFixed(4)}`);
  console.log(`耗时 ${el}s，输出目录 ${outDir}`);
}

main();
