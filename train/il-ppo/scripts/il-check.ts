// il-check.ts — IL 行为检查（il-ppo 技术文档 §6 退出判据②）
//
// 同状态重放（teacher forcing）：抽样重放 v1 日志，每拍构建 il-ppo 观测（与训练同构），
// 按段（阶段边界）组批 ONNX 前向 → argmax 解码 → 对比 v1 实际动作：
//   - gate top-1 准确率（ACT/SWITCH）
//   - 候选指针 top-1 准确率（ACT 拍）
//   - amount bin top-1 准确率（加点拍）
//   - 动作类型分布（MOVE/ATTACK/ADD_POINT/SWITCH）vs v1 日志分布
// 判据：① 损失收敛（训练侧）② 本脚本——能走完、四类动作比例正常、动作分布与 v1 日志同构
//
// 用法：npx tsx il-ppo/scripts/il-check.ts [--model ../runs/weights/il-model.onnx] [--games 50] [--seed 0]
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ort from 'onnxruntime-node';
import { ILPPOEnv, parseLogText } from '../env/env.js';
import { matchCandidate, enumCandidates, amountToBin } from '../env/tensorizer.js';
import { CAND_CAP, AMOUNT_BINS, NET_FEATURES } from '../env/format.js';

function get(key: string): string | undefined {
  const i = process.argv.indexOf(`--${key}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const TRAIN_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ILPPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

const modelPath = get('model') ?? path.join(ILPPO_ROOT, 'runs', 'weights', 'il-model.onnx');
const logsDir = get('dir') ?? path.join(TRAIN_ROOT, 'v1', 'runs', 'logs');
const nGames = Number(get('games') ?? '50');
const seed = Number(get('seed') ?? '0');

interface Stats {
  gateHit: number;
  gateTotal: number;
  candHit: number;
  candTotal: number;
  amountHit: number;
  amountTotal: number;
  modelActs: { MOVE: number; ATTACK: number; ADD_POINT: number; SWITCH: number };
  v1Acts: { MOVE: number; ATTACK: number; ADD_POINT: number; SWITCH: number };
  games: number;
  finishedGames: number;
  rejectedDecodes: number;
}

/** 段缓冲：段内观测 + 标签，段结束一次性前向 */
interface SegBuffer {
  scalar: number[][]; // T×32
  force: number[][][];
  net: number[][][];
  spatial: number[][][][];
  events: number[][][];
  prev: number[][];
  cand: number[][][];
  metas: Array<{ gate: number; candIdx: number; amountBin: number; phase: number }>;
  v1Intent: string[];
}

function newSeg(): SegBuffer {
  return {
    scalar: [], force: [], net: [], spatial: [], events: [], prev: [], cand: [], metas: [], v1Intent: [],
  };
}

async function runGame(sess: ort.InferenceSession, text: string, stats: Stats, rng: () => number): Promise<void> {
  const env = ILPPOEnv.fromLogText(text);
  if (!env) return;
  stats.games++;
  let seg: SegBuffer = newSeg();
  const flush = async (): Promise<void> => {
    if (seg.scalar.length === 0) return;
    const T = seg.scalar.length;
    // 段级前向（与训练同构：LSTM 跨拍）
    const feeds: Record<string, ort.Tensor> = {};
    feeds['scalar'] = new ort.Tensor('float32', Float32Array.from(seg.scalar.flat(Infinity)), [1, T, 32]);
    feeds['force'] = new ort.Tensor('float32', Float32Array.from(seg.force.flat(Infinity)), [1, T, 8, 8]);
    feeds['net'] = new ort.Tensor('float32', Float32Array.from(seg.net.flat(Infinity)), [1, T, 4, NET_FEATURES]);
    feeds['spatial'] = new ort.Tensor('float32', Float32Array.from(seg.spatial.flat(Infinity)), [1, T, 18, 15, 17]);
    feeds['events'] = new ort.Tensor('float32', Float32Array.from(seg.events.flat(Infinity)), [1, T, 16, 22]);
    feeds['prev'] = new ort.Tensor('float32', Float32Array.from(seg.prev.flat(Infinity)), [1, T, 12]);
    feeds['cand'] = new ort.Tensor('float32', Float32Array.from(seg.cand.flat(Infinity)), [1, T, 128, 12]);
    const out = await sess.run(feeds);
    const gateLogits = out['gate'].data as Float32Array; // (T,2)
    const candLogits = out['cand_logits'].data as Float32Array; // (T,128)
    const amountLogits = out['amount'].data as Float32Array; // (T,8)

    for (let t = 0; t < T; t++) {
      const meta = seg.metas[t];
      const gate = gateLogits[t * 2] >= gateLogits[t * 2 + 1] ? 0 : 1;
      const gateV1 = meta.gate;
      stats.gateTotal++;
      if (gate === gateV1) stats.gateHit++;
      // 解码动作类型（统计分布）
      if (gate === 1) {
        stats.modelActs.SWITCH++;
      } else if (meta.phase === 1) {
        stats.modelActs.ADD_POINT++;
        // amount 对比
        stats.amountTotal++;
        let bestBin = 0;
        for (let b = 1; b < 8; b++) if (amountLogits[t * 8 + b] > amountLogits[t * 8 + bestBin]) bestBin = b;
        if (bestBin === meta.amountBin) stats.amountHit++;
      } else {
        // ACTION：候选指针
        let bestC = 0;
        for (let c = 1; c < CAND_CAP; c++) {
          if (Number.isFinite(candLogits[t * CAND_CAP + c]) && candLogits[t * CAND_CAP + c] > candLogits[t * CAND_CAP + bestC]) bestC = c;
        }
        // 动作类型从候选解码
        const cbase = t * CAND_CAP * 12 + bestC * 12;
        const kindV = seg.cand[t][bestC][0]; // 0/0.5/1
        stats.modelActs[kindV < 0.25 ? 'MOVE' : kindV < 0.75 ? 'ATTACK' : 'ADD_POINT']++;
        stats.candTotal++;
        if (bestC === meta.candIdx) stats.candHit++;
      }
      stats.v1Acts[seg.v1Intent[t] as keyof typeof stats.v1Acts]++;
    }
    seg = newSeg();
  };

  // 重放：段边界 = 相位切换
  let prevPhase: string | null = null;
  for (const item of parseLogText(text)!.intents) {
    const phase = env.state.phase;
    if (phase === 'ACTION' || phase === 'ADD_POINT') {
      if (prevPhase !== null && prevPhase !== phase) await flush();
      prevPhase = phase;
      const all = enumCandidates(env.state, env.geo);
      const intent = item.intent;
      let labelIdx = -1;
      if (intent.intentType !== 'SWITCH_PHASE') {
        labelIdx = matchCandidate(all, intent);
        if (labelIdx > 0) {
          const [tag] = all.splice(labelIdx, 1);
          all.unshift(tag);
          labelIdx = 0;
        }
      }
      const view = env.observe(all);
      // 反量化 uint8 → [0,1]
      seg.scalar.push(Array.from(view.obs.scalar, (v) => v / 255));
      seg.force.push(Array.from({ length: 8 }, (_, i) => Array.from(view.obs.force.slice(i * 8, i * 8 + 8), (v) => v / 255)));
      seg.net.push(Array.from({ length: 4 }, (_, i) => Array.from(view.obs.net.slice(i * NET_FEATURES, i * NET_FEATURES + NET_FEATURES), (v) => v / 255)));
      seg.spatial.push(
        Array.from({ length: 18 }, (_, ch) =>
          Array.from({ length: 15 }, (_, r) => Array.from(view.obs.spatial.slice(ch * 255 + r * 17, ch * 255 + r * 17 + 17), (v) => v / 255)),
        ),
      );
      seg.events.push(
        Array.from({ length: 16 }, (_, i) => Array.from(view.obs.events.slice(i * 22, i * 22 + 22), (v) => v / 255)),
      );
      seg.prev.push(Array.from(view.obs.prev, (v) => v / 255));
      seg.cand.push(
        Array.from({ length: 128 }, (_, i) => Array.from(view.obs.cand.slice(i * 12, i * 12 + 12), (v) => v / 255)),
      );
      seg.metas.push({
        gate: intent.intentType === 'SWITCH_PHASE' ? 1 : 0,
        candIdx: labelIdx >= 0 ? labelIdx : 0,
        amountBin:
          intent.intentType === 'ADD_POINT'
            ? amountToBin(intent.amount, env.state.forces.find((f) => f.seat === env.state.currentSeat)?.points ?? 0)
            : 0,
        phase: phase === 'ADD_POINT' ? 1 : 0,
      });
      seg.v1Intent.push(intent.intentType === 'SWITCH_PHASE' ? 'SWITCH' : intent.intentType);
    }
    env.step(item.intent, item.fromSeat);
  }
  await flush();
  if (env.state.finished) stats.finishedGames++;
}

function mulberry32(seedNum: number): () => number {
  let a = seedNum >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function main(): Promise<void> {
  const sess = await ort.InferenceSession.create(modelPath, { executionProviders: ['cpu'] });
  console.log(`[il-check] 模型加载: ${modelPath}`);

  const files = readdirSync(logsDir)
    .filter((f) => /^game-(\d+)\.jsonl$/.test(f))
    .map((f) => {
      const n = parseInt(f.match(/^game-(\d+)/)![1], 10);
      return { f, n };
    })
    .filter((x) => x.n >= 4461)
    .sort((a, b) => a.n - b.n);
  const rng = mulberry32(seed);
  const picked: string[] = [];
  for (const f of files) {
    if (rng() < nGames / files.length && picked.length < nGames) picked.push(f.f);
  }
  if (picked.length === 0) picked.push(files[0].f);
  console.log(`[il-check] 抽样 ${picked.length} 局（seed=${seed}）`);

  const stats: Stats = {
    gateHit: 0, gateTotal: 0, candHit: 0, candTotal: 0, amountHit: 0, amountTotal: 0,
    modelActs: { MOVE: 0, ATTACK: 0, ADD_POINT: 0, SWITCH: 0 },
    v1Acts: { MOVE: 0, ATTACK: 0, ADD_POINT: 0, SWITCH: 0 },
    games: 0, finishedGames: 0, rejectedDecodes: 0,
  };
  for (const f of picked) {
    await runGame(sess, readFileSync(path.join(logsDir, f), 'utf8'), stats, rng);
  }

  const gAcc = stats.gateTotal > 0 ? stats.gateHit / stats.gateTotal : 0;
  const cAcc = stats.candTotal > 0 ? stats.candHit / stats.candTotal : 0;
  const aAcc = stats.amountTotal > 0 ? stats.amountHit / stats.amountTotal : 0;
  const dist = (x: { MOVE: number; ATTACK: number; ADD_POINT: number; SWITCH: number }): Record<string, number> => {
    const n = x.MOVE + x.ATTACK + x.ADD_POINT + x.SWITCH;
    return {
      MOVE: x.MOVE / n, ATTACK: x.ATTACK / n, ADD_POINT: x.ADD_POINT / n, SWITCH: x.SWITCH / n,
    };
  };
  const report = {
    model: modelPath,
    games: stats.games,
    finishedGames: stats.finishedGames,
    gateAccuracy: gAcc,
    candAccuracy: cAcc,
    amountAccuracy: aAcc,
    modelActionDist: dist(stats.modelActs),
    v1ActionDist: dist(stats.v1Acts),
    rawCounts: { model: stats.modelActs, v1: stats.v1Acts },
  };
  const outPath = path.join(ILPPO_ROOT, 'runs', 'il-check-report.json');
  writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log('==================== IL 行为检查 ====================');
  console.log(`局数=${stats.games} 完整走完=${stats.finishedGames}`);
  console.log(`gate 准确率: ${(gAcc * 100).toFixed(2)}% (${stats.gateHit}/${stats.gateTotal})`);
  console.log(`候选指针准确率: ${(cAcc * 100).toFixed(2)}% (${stats.candHit}/${stats.candTotal})`);
  console.log(`amount bin 准确率: ${(aAcc * 100).toFixed(2)}% (${stats.amountHit}/${stats.amountTotal})`);
  console.log(`动作分布（模型 vs v1）:`);
  console.log(`  MOVE      ${(report.modelActionDist.MOVE * 100).toFixed(1)}% vs ${(report.v1ActionDist.MOVE * 100).toFixed(1)}%`);
  console.log(`  ATTACK    ${(report.modelActionDist.ATTACK * 100).toFixed(1)}% vs ${(report.v1ActionDist.ATTACK * 100).toFixed(1)}%`);
  console.log(`  ADD_POINT ${(report.modelActionDist.ADD_POINT * 100).toFixed(1)}% vs ${(report.v1ActionDist.ADD_POINT * 100).toFixed(1)}%`);
  console.log(`  SWITCH    ${(report.modelActionDist.SWITCH * 100).toFixed(1)}% vs ${(report.v1ActionDist.SWITCH * 100).toFixed(1)}%`);
  console.log(`报告: ${outPath}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
