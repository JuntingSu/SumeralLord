// il-check.ts — IL 行为检查（v3：双候选池，判据②）
//
// 同状态重放（teacher forcing）：抽样重放 v1 日志，每拍构建 il-ppo 观测（与训练同构），
// 按段组批 ONNX 前向 → argmax 解码 → 对比 v1 实际动作：
//   - 行动池 top-1（A 头，MOVE/ATTACK (from,to) 或 SWITCH 槽）
//   - 加点池 top-1（P 头，(坐标,档位) 组合或 SWITCH 槽）
//   - 动作类型分布（MOVE/ATTACK/ADD_POINT/SWITCH）vs v1 日志分布（SWITCH 比例仅报告，不验收）
// 加点重放与 il-extract 同口径：阶段内合并 → 二进制分解 → 排序（坐标+档位升序）后逐操作对比。
// 判据② 验收线：行动池 ≥45%、加点池 ≥45%（--act-thresh/--add-thresh）；走完率 ≥80%（--finish-thresh）。
//
// 用法：npx tsx il-ppo/scripts/il-check.ts [--model ../runs/weights/il-model.onnx] [--games 50] [--seed 0]
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ort from 'onnxruntime-node';
import type { PlayerIntent } from '@dl/shared';
import { ILPPOEnv, parseLogText } from '../env/env.js';
import { matchCandidate, enumCandidates } from '../env/tensorizer.js';
import { CAND_CAP, CAND_DIM, NET_FEATURES } from '../env/format.js';

function get(key: string): string | undefined {
  const i = process.argv.indexOf(`--${key}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
function num(key: string, def: number): number {
  const v = get(key);
  return v === undefined ? def : Number(v);
}

const TRAIN_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ILPPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const modelPath = get('model') ?? path.join(ILPPO_ROOT, 'runs', 'weights', 'il-model.onnx');
const logsDir = get('dir') ?? path.join(TRAIN_ROOT, 'v1', 'runs', 'logs');
const nGames = Number(get('games') ?? '50');
const seed = Number(get('seed') ?? '0');
const TURN_CUTOFF = Number(get('turn-cutoff') ?? '16'); // 与 il-extract 一致

// 判据② 验收线（v3：双池各 ≥45%；SWITCH 比例仅报告；传 0 禁用单项）
const actThresh = num('act-thresh', 45);
const addThresh = num('add-thresh', 45);
const finishThresh = num('finish-thresh', 80);

interface Stats {
  actHit: number;
  actTotal: number;
  addHit: number;
  addTotal: number;
  modelActs: { MOVE: number; ATTACK: number; ADD_POINT: number; SWITCH: number };
  v1Acts: { MOVE: number; ATTACK: number; ADD_POINT: number; SWITCH: number };
  games: number;
  finishedGames: number;
}

interface SegBuffer {
  scalar: number[][];
  force: number[][][];
  net: number[][][];
  spatial: number[][][][];
  events: number[][][];
  prev: number[][];
  cand: number[][][];
  metas: Array<{ candIdx: number; valid: number; phase: number }>;
  v1Intent: string[];
}

function newSeg(): SegBuffer {
  return { scalar: [], force: [], net: [], spatial: [], events: [], prev: [], cand: [], metas: [], v1Intent: [] };
}

/** 二进制分解（唯一表示，每档至多一次）；合计 >63 返回 null */
function decompose(total: number): number[] | null {
  if (total <= 0 || total > 63) return null;
  const ops: number[] = [];
  let rem = total;
  for (let i = 5; i >= 0; i--) {
    const v = 1 << i;
    if (rem >= v) {
      ops.push(v);
      rem -= v;
    }
  }
  return ops;
}

async function runGame(sess: ort.InferenceSession, text: string, stats: Stats): Promise<void> {
  const env = ILPPOEnv.fromLogText(text);
  if (!env) return;
  stats.games++;
  let seg: SegBuffer = newSeg();

  const pushObs = (
    intent: PlayerIntent | null,
    isSwitch: boolean,
    _phase: 'ACTION' | 'ADD_POINT',
    usedBins?: Map<number, number[]>,
  ): void => {
    // 阶段以「产观测这一刻的真实状态」为准（同 il-extract：flush 回放可能触发自动切换，捕获值会过期）
    const phase: 'ACTION' | 'ADD_POINT' = env.state.phase === 'ADD_POINT' ? 'ADD_POINT' : 'ACTION';
    const all = enumCandidates(env.state, env.geo, usedBins);
    let labelIdx = -1;
    let valid = 1;
    if (!isSwitch && intent) {
      labelIdx = matchCandidate(all, intent);
      if (labelIdx < 0) {
        valid = 0;
        labelIdx = 0;
      } else {
        const [tag] = all.splice(labelIdx, 1);
        all.unshift(tag);
        labelIdx = 0;
      }
    } else if (isSwitch) {
      labelIdx = Math.min(all.length - 1, CAND_CAP - 1); // SWITCH 槽（固定在截断窗口末尾）
    }
    const view = env.observe(all.slice(0, CAND_CAP));
    seg.scalar.push(Array.from(view.obs.scalar, (v) => v / 255));
    seg.force.push(Array.from({ length: 8 }, (_, i) => Array.from(view.obs.force.slice(i * 8, i * 8 + 8), (v) => v / 255)));
    seg.net.push(Array.from({ length: 4 }, (_, i) => Array.from(view.obs.net.slice(i * NET_FEATURES, i * NET_FEATURES + NET_FEATURES), (v) => v / 255)));
    seg.spatial.push(
      Array.from({ length: 18 }, (_, ch) =>
        Array.from({ length: 15 }, (_, r) => Array.from(view.obs.spatial.slice(ch * 255 + r * 17, ch * 255 + r * 17 + 17), (v) => v / 255)),
      ),
    );
    seg.events.push(Array.from({ length: 16 }, (_, i) => Array.from(view.obs.events.slice(i * 22, i * 22 + 22), (v) => v / 255)));
    seg.prev.push(Array.from(view.obs.prev, (v) => v / 255));
    seg.cand.push(Array.from({ length: 128 }, (_, i) => Array.from(view.obs.cand.slice(i * CAND_DIM, i * CAND_DIM + CAND_DIM), (v) => v / 255)));
    seg.metas.push({ candIdx: labelIdx, valid, phase: phase === 'ADD_POINT' ? 1 : 0 });
    seg.v1Intent.push(isSwitch ? 'SWITCH' : (intent?.intentType ?? '?'));
  };

  const flush = async (): Promise<void> => {
    if (seg.scalar.length === 0) return;
    const T = seg.scalar.length;
    const feeds: Record<string, ort.Tensor> = {
      scalar: new ort.Tensor('float32', Float32Array.from(seg.scalar.flat(Infinity)), [1, T, 32]),
      force: new ort.Tensor('float32', Float32Array.from(seg.force.flat(Infinity)), [1, T, 8, 8]),
      net: new ort.Tensor('float32', Float32Array.from(seg.net.flat(Infinity)), [1, T, 4, NET_FEATURES]),
      spatial: new ort.Tensor('float32', Float32Array.from(seg.spatial.flat(Infinity)), [1, T, 18, 15, 17]),
      events: new ort.Tensor('float32', Float32Array.from(seg.events.flat(Infinity)), [1, T, 16, 22]),
      prev: new ort.Tensor('float32', Float32Array.from(seg.prev.flat(Infinity)), [1, T, 12]),
      cand: new ort.Tensor('float32', Float32Array.from(seg.cand.flat(Infinity)), [1, T, CAND_CAP, CAND_DIM]),
    };
    const out = await sess.run(feeds);
    const candA = out['cand_A'].data as Float32Array;
    const candP = out['cand_P'].data as Float32Array;

    for (let t = 0; t < T; t++) {
      const meta = seg.metas[t];
      const logits = meta.phase === 1 ? candP : candA;
      let bestC = 0;
      for (let c = 1; c < CAND_CAP; c++) {
        const base = t * CAND_CAP;
        if (Number.isFinite(logits[base + c]) && logits[base + c] > logits[base + bestC]) bestC = c;
      }
      if (meta.phase === 1) {
        stats.addTotal++;
        if (meta.valid === 1 && bestC === meta.candIdx) stats.addHit++;
      } else {
        stats.actTotal++;
        if (meta.valid === 1 && bestC === meta.candIdx) stats.actHit++;
      }
      // 模型动作类型分布（从池末 SWITCH 槽与 kind 判定；SWITCH 标记位 A=[19] P=[16]）
      const kindV = seg.cand[t] ? seg.cand[t][bestC][0] : 0; // 0=MOVE 0.5=ATTACK 1=ADD_POINT
      const isSwitchSlot = seg.cand[t] ? seg.cand[t][bestC][meta.phase === 1 ? 16 : 19] > 0.5 : false;
      if (isSwitchSlot) stats.modelActs.SWITCH++;
      else if (kindV > 0.75) stats.modelActs.ADD_POINT++;
      else if (kindV > 0.25) stats.modelActs.ATTACK++;
      else stats.modelActs.MOVE++;
      stats.v1Acts[seg.v1Intent[t] as keyof typeof stats.v1Acts]++;
    }
    seg = newSeg();
  };

  // 重放（含加点阶段改造：合并 → 分解 → 排序）
  let prevPhase: string | null = null;
  let pendingAdd: Array<{ coordinate: number; amount: number }> = [];
  const flushAdd = async (): Promise<void> => {
    if (pendingAdd.length === 0) return;
    const byCoord = new Map<number, number>();
    for (const p of pendingAdd) byCoord.set(p.coordinate, (byCoord.get(p.coordinate) ?? 0) + p.amount);
    const ops: Array<{ coordinate: number; amount: number }> = [];
    for (const [coord, total] of byCoord) {
      const parts = decompose(total);
      if (!parts) continue;
      for (const v of parts) ops.push({ coordinate: coord, amount: v });
    }
    ops.sort((a, b) => a.coordinate - b.coordinate || a.amount - b.amount);
    // 已用档位与 il-extract / 推理侧同口径（每兵每档至多一次）；不排除会让 check 的候选集大于模型实际面对的
    const usedBins = new Map<number, number[]>();
    for (const op of ops) {
      if (env.state.turn > TURN_CUTOFF) {
        env.step({ intentType: 'ADD_POINT', coordinate: op.coordinate, amount: op.amount }, env.state.currentSeat);
        continue;
      }
      const intent: PlayerIntent = { intentType: 'ADD_POINT', coordinate: op.coordinate, amount: op.amount };
      pushObs(intent, false, 'ADD_POINT', usedBins);
      env.step(intent, env.state.currentSeat);
      const arr = usedBins.get(op.coordinate) ?? [];
      arr.push(Math.log2(op.amount));
      usedBins.set(op.coordinate, arr);
      if (env.state.phase !== 'ADD_POINT') await flush();
      prevPhase = env.state.phase;
    }
    pendingAdd = [];
  };

  for (const item of parseLogText(text)!.intents) {
    const phase = env.state.phase;
    if (phase === 'ADD_POINT') {
      if (item.intent.intentType === 'ADD_POINT' && item.intent.amount > 0) {
        if (prevPhase !== phase) { /* 段边界在下方统一处理 */ }
        if (prevPhase !== null && prevPhase !== phase) await flush();
        prevPhase = phase;
        pendingAdd.push({ coordinate: item.intent.coordinate, amount: item.intent.amount });
        continue;
      }
      if (prevPhase !== null && prevPhase !== phase) await flush();
      prevPhase = phase;
      await flushAdd();
    }
    if (phase === 'ACTION' || phase === 'ADD_POINT') {
      if (prevPhase !== null && prevPhase !== phase) await flush();
      prevPhase = phase;
      const isSwitch = item.intent.intentType === 'SWITCH_PHASE';
      if (env.state.turn > TURN_CUTOFF) {
        env.step(item.intent, item.fromSeat);
        continue;
      }
      if (isSwitch) {
        pushObs(null, true, phase as 'ACTION' | 'ADD_POINT');
      } else if (item.intent.intentType === 'MOVE' || item.intent.intentType === 'ATTACK') {
        pushObs(item.intent, false, 'ACTION');
      } else {
        env.step(item.intent, item.fromSeat);
        continue;
      }
      env.step(item.intent, item.fromSeat);
      if (env.state.phase !== phase) {
        await flush();
        prevPhase = env.state.phase;
      }
    } else {
      env.step(item.intent, item.fromSeat);
    }
  }
  await flushAdd();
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
    .map((f) => ({ f, n: parseInt(f.match(/^game-(\d+)/)![1], 10) }))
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
    actHit: 0, actTotal: 0, addHit: 0, addTotal: 0,
    modelActs: { MOVE: 0, ATTACK: 0, ADD_POINT: 0, SWITCH: 0 },
    v1Acts: { MOVE: 0, ATTACK: 0, ADD_POINT: 0, SWITCH: 0 },
    games: 0, finishedGames: 0,
  };
  for (const f of picked) {
    await runGame(sess, readFileSync(path.join(logsDir, f), 'utf8'), stats);
  }

  const aAcc = stats.actTotal > 0 ? stats.actHit / stats.actTotal : 0;
  const dAcc = stats.addTotal > 0 ? stats.addHit / stats.addTotal : 0;
  const dist = (x: { MOVE: number; ATTACK: number; ADD_POINT: number; SWITCH: number }): Record<string, number> => {
    const n = x.MOVE + x.ATTACK + x.ADD_POINT + x.SWITCH;
    return { MOVE: x.MOVE / n, ATTACK: x.ATTACK / n, ADD_POINT: x.ADD_POINT / n, SWITCH: x.SWITCH / n };
  };
  const modelDist = dist(stats.modelActs);
  const v1Dist = dist(stats.v1Acts);
  const finishRate = stats.games > 0 ? stats.finishedGames / stats.games : 0;
  const criteria = {
    act: { pass: actThresh <= 0 || aAcc * 100 >= actThresh, value: aAcc * 100, thresh: actThresh },
    add: { pass: addThresh <= 0 || dAcc * 100 >= addThresh, value: dAcc * 100, thresh: addThresh },
    finished: { pass: finishThresh <= 0 || finishRate * 100 >= finishThresh, value: finishRate * 100, thresh: finishThresh },
  };
  const overallPass = Object.values(criteria).every((c) => c.pass);
  const report = {
    model: modelPath,
    games: stats.games,
    finishedGames: stats.finishedGames,
    actAccuracy: aAcc,
    addAccuracy: dAcc,
    modelActionDist: modelDist,
    v1ActionDist: v1Dist,
    rawCounts: { model: stats.modelActs, v1: stats.v1Acts },
    criteria,
    overallPass,
  };
  const outPath = path.join(ILPPO_ROOT, 'runs', 'il-check-report.json');
  writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log('==================== IL 行为检查 ====================');
  console.log(`局数=${stats.games} 完整走完=${stats.finishedGames}`);
  console.log(`行动池 cand top-1: ${(aAcc * 100).toFixed(2)}% (${stats.actHit}/${stats.actTotal})`);
  console.log(`加点池 cand top-1: ${(dAcc * 100).toFixed(2)}% (${stats.addHit}/${stats.addTotal})`);
  console.log(`动作分布（模型 vs v1）:`);
  console.log(`  MOVE      ${(modelDist.MOVE * 100).toFixed(1)}% vs ${(v1Dist.MOVE * 100).toFixed(1)}%`);
  console.log(`  ATTACK    ${(modelDist.ATTACK * 100).toFixed(1)}% vs ${(v1Dist.ATTACK * 100).toFixed(1)}%`);
  console.log(`  ADD_POINT ${(modelDist.ADD_POINT * 100).toFixed(1)}% vs ${(v1Dist.ADD_POINT * 100).toFixed(1)}%`);
  console.log(`  SWITCH    ${(modelDist.SWITCH * 100).toFixed(1)}% vs ${(v1Dist.SWITCH * 100).toFixed(1)}%（仅报告，不验收）`);
  console.log('==================== 判据② 验收线 ====================');
  console.log(`行动池 ≥ ${actThresh}%: ${criteria.act.pass ? 'PASS' : 'FAIL'} (${criteria.act.value.toFixed(2)}%)`);
  console.log(`加点池 ≥ ${addThresh}%: ${criteria.add.pass ? 'PASS' : 'FAIL'} (${criteria.add.value.toFixed(2)}%)`);
  console.log(`完整走完 ≥ ${finishThresh}%: ${criteria.finished.pass ? 'PASS' : 'FAIL'} (${criteria.finished.value.toFixed(2)}%)`);
  console.log(`总体: ${overallPass ? 'PASS（判据② 达标）' : 'FAIL'}`);
  console.log(`报告: ${outPath}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
