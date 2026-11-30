// il-extract.ts — IL 数据管线：v1 对局日志 → il-ppo 观测+标签二进制 cache（v3）
//
// 流程（每局）：
//   GAME_START → initState → 逐条意图：
//     行动阶段（ACTION）：逐拍观测 + 标签（候选槽）→ applyIntent
//     加点阶段（ADD_POINT）：**缓冲**阶段内全部 ADD_POINT 意图，阶段结束时：
//       ① 合并（同坐标求和）→ ② 二进制分解（{1,2,4,8,16,32}，每兵每档至多一次）→
//       ③ 排序（坐标不减 + 档位升序）→ ④ 按规范序列逐个执行 + 产样本
//   SWITCH_PHASE → 候选 SWITCH 槽标签
//   turn > 16 的拍不产样本（v3 §4.4；仅执行推进状态）
// 筛选局号 ≥ 4461（game-004461 起，v45~v65 权重段）。
//
// 用法：npx tsx il-ppo/scripts/il-extract.ts [--dir ../v1/runs/logs] [--from 4461] [--out ../runs/il-cache] [--max-games 0]
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PlayerIntent } from '@dl/shared';
import { ILPPOEnv, parseLogText } from '../env/env.js';
import { matchCandidate, enumCandidates } from '../env/tensorizer.js';
import type { QuantizedObs } from '../env/tensorizer.js';
import { clearNetworkCache } from '../env/networks.js';
import {
  BYTES_PER_RECORD,
  RECORDS_PER_FILE,
  IL_CACHE_MAGIC,
  IL_CACHE_VERSION,
  HEADER_BYTES,
  META_DIM,
  META_CAND_IDX,
  META_VALID,
  META_SEG_BOUNDARY,
  META_PHASE,
  META_SEAT,
  META_GAE_CUT,
  CAND_CAP,
  encodeHeader,
} from '../env/format.js';

function get(key: string): string | undefined {
  const i = process.argv.indexOf(`--${key}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

/** 收集某 flag 的全部出现（顺序即命令行出现顺序） */
function getAll(key: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < process.argv.length - 1; i++) {
    if (process.argv[i] === `--${key}`) out.push(process.argv[i + 1]);
  }
  return out;
}

const TRAIN_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ILPPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// 多源日志目录：--dir 可重复；--from 按出现序号与 --dir 配对，缺省时沿用最后一个（默认 4461）。
// 例：--dir v1/runs/logs --from 4461 --dir v1/runs/logs-v45v65 --from 0
const dirArgs = getAll('dir');
const sourceDirs = dirArgs.length > 0 ? dirArgs : [path.join(TRAIN_ROOT, 'v1', 'runs', 'logs')];
const fromArgs = getAll('from');
const sourceFrom = sourceDirs.map((_, i) => Number(fromArgs[i] ?? fromArgs[fromArgs.length - 1] ?? '4461'));
const outDir = get('out') ?? path.join(ILPPO_ROOT, 'runs', 'il-cache');
const maxGames = Number(get('max-games') ?? '0');
/** v3 §4.4：不学习 turn > TURN_CUTOFF 的拍 */
const TURN_CUTOFF = Number(get('turn-cutoff') ?? '16');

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
  label: { move: number; attack: number; addpt: number; sw: number };
  turnedCut: number; // turn 截断跳过的拍
}

/** 二进制分解（唯一表示，每档至多一次）；合计 >63 返回 null（§3.3 不处理） */
function decompose(total: number): number[] | null {
  if (total <= 0 || total > 63) return null;
  const ops: number[] = [];
  let rem = total;
  for (let i = 5; i >= 0; i--) {
    const v = 1 << i; // 32,16,8,4,2,1
    if (rem >= v) {
      ops.push(v);
      rem -= v;
    }
  }
  return ops;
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
    label: { move: 0, attack: 0, addpt: 0, sw: 0 },
    turnedCut: 0,
  };
  let pendingBoundary = true; // 每局第一拍也是段起点
  let inSegment = false;

  // 产一拍样本（决策点：观察 + 标签 + meta + applyIntent）
  const emit = (intent: PlayerIntent, fromSeat: number, _phase: 'ACTION' | 'ADD_POINT', isSwitch: boolean, usedBins?: Map<number, number[]>): void => {
    if (env.state.turn > TURN_CUTOFF) {
      stats.turnedCut++;
      env.step(intent, fromSeat);
      return;
    }
    // 阶段必须以「产观测这一刻的真实状态」为准：flushAdd 回放加点操作时，点数用尽会让 reducer 自动切到
    // ACTION，而调用方在循环顶部捕获的 phase 已经过期（曾把 14.5 万拍标成加点，其观测/候选/标签实为行动池）
    const phase: 'ACTION' | 'ADD_POINT' = env.state.phase === 'ADD_POINT' ? 'ADD_POINT' : 'ACTION';
    const all = enumCandidates(env.state, env.geo, usedBins);
    let labelIdx = -1;
    if (!isSwitch) {
      labelIdx = matchCandidate(all, intent);
      if (labelIdx < 0) {
        stats.unmatched++;
        env.step(intent, fromSeat);
        return;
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

    const meta = new Int16Array(META_DIM);
    meta[META_PHASE] = phase === 'ACTION' ? 0 : 1;
    meta[META_SEAT] = fromSeat;
    meta[META_SEG_BOUNDARY] = segBoundary ? 1 : 0;
    meta[META_GAE_CUT] = 0; // IL 无事件切口（§5.2 切口仅 PPO 阶段）
    if (isSwitch) {
      // SWITCH 槽固定在截断窗口末尾：池 > 容量时其下标为 CAND_CAP-1（否则 cand_idx 越界，CE 报错）
      meta[META_CAND_IDX] = Math.min(all.length - 1, CAND_CAP - 1);
      meta[META_VALID] = 1;
      stats.label.sw++;
    } else {
      meta[META_CAND_IDX] = labelIdx;
      meta[META_VALID] = 1;
      if (phase === 'ADD_POINT') stats.label.addpt++;
      else if (intent.intentType === 'MOVE') stats.label.move++;
      else stats.label.attack++;
    }

    const chain = env.step(intent, fromSeat);
    if (chain.length === 0) {
      stats.rejected++;
      return;
    }
    writer.append(view.obs, meta);
    stats.samples++;
    if (env.state.phase !== phase) pendingBoundary = true;
  };

  // flush 加点阶段缓冲：合并 → 分解 → 排序 → 逐个执行+产样本
  const flushAdd = (pending: Array<{ coordinate: number; amount: number }>, seat: number): void => {
    const byCoord = new Map<number, number>();
    for (const p of pending) byCoord.set(p.coordinate, (byCoord.get(p.coordinate) ?? 0) + p.amount);
    const ops: Array<{ coordinate: number; amount: number }> = [];
    for (const [coord, total] of byCoord) {
      const parts = decompose(total);
      if (!parts) continue; // >63 不处理（§3.3）
      for (const v of parts) ops.push({ coordinate: coord, amount: v });
    }
    // 排序：坐标不减 + 档位升序
    ops.sort((a, b) => a.coordinate - b.coordinate || a.amount - b.amount);
    // 逐操作产样本并维护已用档位（每兵每档至多一次；候选枚举时排除已用组合，训练/推理一致）
    const usedBins = new Map<number, number[]>();
    for (const op of ops) {
      emit({ intentType: 'ADD_POINT', coordinate: op.coordinate, amount: op.amount }, seat, 'ADD_POINT', false, usedBins);
      const arr = usedBins.get(op.coordinate) ?? [];
      arr.push(Math.log2(op.amount)); // 档位索引（amount ∈ {1,2,4,8,16,32}）
      usedBins.set(op.coordinate, arr);
    }
  };

  // 主循环：逐意图
  let pendingAdd: Array<{ coordinate: number; amount: number }> = [];
  for (const item of parsed.intents) {
    const phase = env.state.phase as 'ACTION' | 'ADD_POINT';
    if (phase === 'ADD_POINT') {
      if (item.intent.intentType === 'ADD_POINT' && item.intent.amount > 0) {
        pendingAdd.push({ coordinate: item.intent.coordinate, amount: item.intent.amount });
        continue; // 入缓冲，不执行
      }
      // 离开加点阶段：先 flush（当前座次 = 加点方）
      flushAdd(pendingAdd, env.state.currentSeat);
      pendingAdd = [];
    }
    if (phase === 'ACTION') {
      const isSwitch = item.intent.intentType === 'SWITCH_PHASE';
      if (!isSwitch && item.intent.intentType !== 'MOVE' && item.intent.intentType !== 'ATTACK') {
        env.step(item.intent, item.fromSeat);
        continue;
      }
      emit(item.intent, item.fromSeat, 'ACTION', isSwitch);
    } else {
      // ADD_POINT 阶段处理非 ADD_POINT 意图（SWITCH 等）
      emit(item.intent, item.fromSeat, 'ADD_POINT', item.intent.intentType === 'SWITCH_PHASE');
    }
  }
  // 局末残留缓冲
  if (pendingAdd.length > 0) flushAdd(pendingAdd, env.state.currentSeat);
  if (inSegment) stats.segs++;
  return stats;
}

// ---------- 主流程 ----------

function main(): void {
  const files: Array<{ dir: string; f: string; n: number }> = [];
  for (let si = 0; si < sourceDirs.length; si++) {
    const dir = sourceDirs[si];
    const fromGame = sourceFrom[si];
    if (!existsSync(dir)) throw new Error(`日志目录不存在: ${dir}`);
    const hits = readdirSync(dir)
      .filter((f) => /^game-(\d+)\.jsonl$/.test(f))
      .map((f) => {
        const n = parseInt(f.match(/^game-(\d+)/)![1], 10);
        return { dir, f, n };
      })
      .filter((x) => x.n >= fromGame)
      .sort((a, b) => a.n - b.n);
    console.log(`[il-extract]   源 ${dir}：筛选 game-${String(fromGame).padStart(6, '0')}+ → ${hits.length} 局`);
    files.push(...hits);
  }
  console.log(`[il-extract] 共 ${sourceDirs.length} 个源、合计 ${files.length} 局，turn 截断 >${TURN_CUTOFF}`);

  const writer = new CacheWriter(outDir);
  let totalSamples = 0;
  let totalIntents = 0;
  let totalRejected = 0;
  let totalUnmatched = 0;
  let totalSegs = 0;
  let totalCut = 0;
  const labelSum = { move: 0, attack: 0, addpt: 0, sw: 0 };
  const t0 = Date.now();

  const n = maxGames > 0 ? Math.min(maxGames, files.length) : files.length;
  for (let i = 0; i < n; i++) {
    const { dir, f, n: gameNo } = files[i];
    const text = readFileSync(path.join(dir, f), 'utf8');
    const st = extractGame(text, writer);
    if (!st) continue;
    totalIntents += st.intents;
    totalSamples += st.samples;
    totalRejected += st.rejected;
    totalUnmatched += st.unmatched;
    totalSegs += st.segs;
    totalCut += st.turnedCut;
    labelSum.move += st.label.move;
    labelSum.attack += st.label.attack;
    labelSum.addpt += st.label.addpt;
    labelSum.sw += st.label.sw;
    if (i % 25 === 0 || i === n - 1) {
      const el = ((Date.now() - t0) / 1000).toFixed(0);
      console.log(
        `[il-extract] ${i + 1}/${n} 局 (game-${String(gameNo).padStart(6, '0')}) 样本=${totalSamples} 段=${totalSegs} 拒绝=${totalRejected} 未匹配=${totalUnmatched} turn截断=${totalCut} 耗时=${el}s`,
      );
    }
  }
  writer.finish();

  const el = ((Date.now() - t0) / 1000).toFixed(0);
  console.log('==================== IL 提取完成 ====================');
  console.log(`局数=${n} 意图=${totalIntents} 样本=${totalSamples} 段=${totalSegs} 拒绝=${totalRejected} 未匹配=${totalUnmatched} turn截断=${totalCut}`);
  console.log(`动作标签: MOVE=${labelSum.move} ATTACK=${labelSum.attack} ADD_POINT=${labelSum.addpt} SWITCH=${labelSum.sw}`);
  console.log(`标签匹配率: ${((totalSamples - totalUnmatched) / Math.max(1, totalSamples)).toFixed(4)}`);
  console.log(`耗时 ${el}s，输出目录 ${outDir}`);
}

main();
