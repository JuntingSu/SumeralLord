// ppo-rollout-worker.ts — PPO rollout 采集子进程（由 ppo-rollout.ts 以多进程方式派生，§5.3）
//
// 以 tsx 子进程运行（父进程 spawn 与自身相同的 loader flags），每进程独立加载策略 ONNX
// （当前策略 + 历史快照池）、独立随机源，负责 [--start, --start+--count) 局号：
// 采样对弈 → 每拍观测/动作/reward/value → 落地 .feat/.rl（+可选 JSONL 回放日志），
// 每局完成后向 stdout 输出一行 JSON（reward ledger 数据，§5.1）。
//
// 用法：
//   npx tsx il-ppo/scripts/ppo-rollout-worker.ts --model <onnx> --out <dir> --start 0 --count 8
//       --temp 1.0 --beta 0.9 --seed 0 --v1-ratio 0.3 --v1-weights v45 --snapshot-dir <dir>
//       [--log-json] [--maps <dir>]
//
// 对局模式（§5.4 对手与匹配）：
//  - v1 局（v1Ratio，默认 30%）：固定 v1 对手（planMctsTurn + v45 权重）——只记录当前策略方拍；
//  - 自对弈局（其余 70%）：当前策略 vs 历史快照池随机抽一个（池空则对当前策略自身）——
//    对手为当前策略时两方拍都记录（同策略 logp 一致），否则只记录当前策略方拍。
//
// 奖励口径（§5.1/§5.5，2026-10-08 修订）：
//  - reward = β × 原始 shaping（stepReward 未缩放，β 由 --beta 传入）
//  - 终局 ±1000（原始量级，不缩放）加到双方各自最后一拍，done=1
// 事件切口（§5.2）：该拍原始 shaping 正项总分 > 30（不含负项）→ 下一记录拍标记 META_GAE_CUT
//  （只切 GAE，LSTM 不重置；阶段边界仍由 META_SEG_BOUNDARY 标记）
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ort from 'onnxruntime-node';
import { initState } from '@dl/shared';
import type { MapFullData, PlayerIntent, GameState } from '@dl/shared';
import { ILPPOEnv, FORCED_END_STEPS } from '../env/env.js';
import { enumCandidates } from '../env/tensorizer.js';
import type { QuantizedObs } from '../env/tensorizer.js';
import {
  CAND_CAP,
  AMOUNT_BINS,
  META_DIM,
  META_GATE,
  META_CAND_IDX,
  META_AMOUNT_BIN,
  META_VALID,
  META_SEG_BOUNDARY,
  META_PHASE,
  META_SEAT,
  META_GAE_CUT,
  BYTES_PER_RECORD,
  encodeHeader,
} from '../env/format.js';
import { captureBefore, stepReward, terminalReward } from '../env/reward.js';
import { writeGameJsonLog, type AppliedIntent } from '../env/jsonlog.js';
import { initMctsWeights, planMctsTurn } from '../../v1/lib/online.js';
import { WEIGHTS_DIR } from '../../v1/lib/paths.js';

function get(key: string): string | undefined {
  const i = process.argv.indexOf(`--${key}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function getNum(key: string, dflt: number): number {
  const v = get(key);
  return v === undefined ? dflt : Number(v);
}

export interface WorkerInput {
  modelPath: string;
  snapshotPaths: string[];
  v1Enabled: boolean;
  v1WeightsPath: string | null;
  mapsDir: string;
  mapFiles: string[];
  games: number[]; // 本进程负责的局号（g 全局索引，map/模式/随机源均按 g 确定）
  temp: number;
  beta: number;
  seed: number;
  outDir: string;
  logJson: boolean;
  v1Ratio: number; // 0~1，v1 局占比（按 g%10 分配）
}

export interface WorkerResult {
  g: number;
  mode: 'self' | 'v1';
  steps: number;
  finished: boolean;
  forced: boolean;
  shapingPos: number; // 记录拍原始正项 shaping 总和（§5.6 训练前测量数据源）
  shapingNeg: number;
  items: Record<string, number>; // 记录拍各奖励条目累计（reward ledger §5.1）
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

/** 每局独立随机源：只依赖 (seed, g)，与游戏 seed（字符串）解耦（§5.3），跨线程可复现 */
function perGameRng(seed: number, g: number): () => number {
  return mulberry32(((seed >>> 0) ^ Math.imul(g + 1, 0x9e3779b9)) >>> 0);
}

function softmaxSample(logits: Float32Array, validCount: number, temp: number, rng: () => number): { idx: number; logp: number } {
  const L = Math.max(1, Math.min(validCount, logits.length));
  let max = -Infinity;
  for (let i = 0; i < L; i++) max = Math.max(max, logits[i]);
  let sum = 0;
  const p = new Float64Array(L);
  for (let i = 0; i < L; i++) {
    p[i] = Math.exp((logits[i] - max) / temp);
    sum += p[i];
  }
  let u = rng() * sum;
  let idx = L - 1;
  for (let i = 0; i < L; i++) {
    u -= p[i];
    if (u <= 0) {
      idx = i;
      break;
    }
  }
  return { idx, logp: Math.log(p[idx] / sum) };
}

interface Decision {
  intent: PlayerIntent;
  gate: number;
  candIdx: number;
  amountBin: number;
  lg: number;
  lc: number;
  la: number;
  value: number;
}

async function decide(sess: ort.InferenceSession, env: ILPPOEnv, temp: number, rng: () => number): Promise<Decision> {
  const all = enumCandidates(env.state, env.geo);
  const view = env.observe(all.slice(0, CAND_CAP));
  const out = await sess.run({
    scalar: new ort.Tensor('float32', Array.from(view.obs.scalar, (v) => v / 255), [1, 1, 32]),
    force: new ort.Tensor('float32', Array.from(view.obs.force, (v) => v / 255), [1, 1, 8, 8]),
    net: new ort.Tensor('float32', Array.from(view.obs.net, (v) => v / 255), [1, 1, 4, 133]),
    spatial: new ort.Tensor('float32', Array.from(view.obs.spatial, (v) => v / 255), [1, 1, 18, 15, 17]),
    events: new ort.Tensor('float32', Array.from(view.obs.events, (v) => v / 255), [1, 1, 16, 22]),
    prev: new ort.Tensor('float32', Array.from(view.obs.prev, (v) => v / 255), [1, 1, 12]),
    cand: new ort.Tensor('float32', Array.from(view.obs.cand, (v) => v / 255), [1, 1, CAND_CAP, 12]),
  });
  const gateL = out['gate'].data as Float32Array;
  const candL = out['cand_logits'].data as Float32Array;
  const amountL = out['amount'].data as Float32Array;
  const value = (out['value'].data as Float32Array)[0];

  const hasAction = view.candCount > 0;
  const g = softmaxSample(gateL, 2, temp, rng);
  // SWITCH 仅在无合法动作时强制（与 il-play 一致：gateSw=+Inf）
  const gate = hasAction ? g.idx : 1;
  const lg = hasAction ? g.logp : 0;

  if (gate === 1) {
    return { intent: { intentType: 'SWITCH_PHASE' }, gate: 1, candIdx: 0, amountBin: 0, lg, lc: 0, la: 0, value };
  }
  const c = softmaxSample(candL, view.candCount, temp, rng);
  const cand = view.candidates[c.idx];
  let amountBin = 0;
  let la = 0;
  if (env.state.phase === 'ADD_POINT') {
    const a = softmaxSample(amountL, AMOUNT_BINS.length, temp, rng);
    amountBin = a.idx;
    la = a.logp;
    const points = env.state.forces.find((f) => f.seat === env.state.currentSeat)?.points ?? 0;
    const binVal = AMOUNT_BINS[amountBin];
    const amount = Math.min(binVal === -1 ? points : binVal, points);
    return {
      intent: { intentType: 'ADD_POINT', coordinate: cand.from, amount },
      gate: 0, candIdx: c.idx, amountBin, lg, lc: c.logp, la, value,
    };
  }
  return {
    intent: cand.kind === 'MOVE' ? { intentType: 'MOVE', from: cand.from, to: cand.to } : { intentType: 'ATTACK', from: cand.from, to: cand.to },
    gate: 0, candIdx: c.idx, amountBin: 0, lg, lc: c.logp, la, value,
  };
}

interface RolloutRecord {
  obs: QuantizedObs;
  meta: Int16Array;
  rl: Float32Array; // [lg, lc, la, reward, value, done]
}

function writeGame(outDir: string, idx: number, records: RolloutRecord[]): void {
  const featBuf = Buffer.alloc(records.length * BYTES_PER_RECORD);
  records.forEach((rec, i) => {
    const off = i * BYTES_PER_RECORD;
    let p = off;
    for (const key of ['scalar', 'force', 'net', 'spatial', 'events', 'prev', 'cand'] as const) {
      const arr = rec.obs[key];
      featBuf.set(arr, p);
      p += arr.length;
    }
    for (let m = 0; m < META_DIM; m++) featBuf.writeInt16LE(rec.meta[m], p + m * 2);
  });
  const head = encodeHeader({ version: 2, recordBytes: BYTES_PER_RECORD, rows: 15, cols: 17, records: records.length });
  const tail = Buffer.alloc(4);
  tail.writeUInt32LE(records.length, 0);
  writeFileSync(path.join(outDir, `game-${String(idx).padStart(6, '0')}.feat`), Buffer.concat([head, featBuf, tail]));

  const rlBuf = Buffer.alloc(records.length * 6 * 4);
  records.forEach((rec, i) => {
    for (let k = 0; k < 6; k++) rlBuf.writeFloatLE(rec.rl[k], i * 24 + k * 4);
  });
  const rlHead = Buffer.alloc(16);
  rlHead.write('V4RLDATA', 0, 'utf8');
  rlHead.writeUInt16LE(1, 8);
  rlHead.writeUInt16LE(6, 10);
  rlHead.writeUInt32LE(records.length, 12);
  writeFileSync(path.join(outDir, `game-${String(idx).padStart(6, '0')}.rl`), Buffer.concat([rlHead, rlBuf]));
}

interface PlayOneResult {
  records: RolloutRecord[];
  finished: boolean;
  steps: number;
  appliedIntents: AppliedIntent[];
  finalState: GameState;
  seed: string;
  shapingPos: number;
  shapingNeg: number;
  items: Record<string, number>;
}

async function playOne(
  sessCur: ort.InferenceSession,
  sessOpp: ort.InferenceSession,
  oppV1: boolean,
  map: MapFullData,
  gameId: string,
  temp: number,
  beta: number,
  rng: () => number,
  modelSeat: number,
): Promise<PlayOneResult> {
  const seatAssignments = [
    { seat: 1, playerId: 900001, isAI: false },
    { seat: 2, playerId: 900002, isAI: false },
  ];
  const timeSettings = { stepTime: 30, gameTime: 600, additionalTime: 10 };
  const seed = gameId;
  const { state } = initState({ map, seatAssignments, seed, timeSettings });
  const env = ILPPOEnv.fromState(state);
  const records: RolloutRecord[] = [];
  const appliedIntents: AppliedIntent[] = [];
  const lastIdxBySeat = new Map<number, number>();
  const oppSeat = modelSeat === 1 ? 2 : 1;
  const oppIsCur = !oppV1 && sessOpp === sessCur; // 同策略自对弈：两方拍都记录（logp 同策略）
  let prevPhase: string | null = null;
  let stall = 0;
  let nextGaeCut = false; // 上一记录拍触发事件切口（原始 shaping 正项 > 30）→ 本记录拍标记
  let v1Queue: PlayerIntent[] | null = null;
  let shapingPos = 0;
  let shapingNeg = 0;
  const items: Record<string, number> = {};

  while (!env.state.finished && env.stepCount < FORCED_END_STEPS) {
    const seat = env.state.currentSeat;
    const isModel = seat === modelSeat;
    const before = captureBefore(env, seat);
    let d: Decision | null = null;
    let intent: PlayerIntent;
    if (isModel) {
      d = await decide(sessCur, env, temp, rng);
      intent = d.intent;
    } else if (oppV1) {
      if (v1Queue === null || v1Queue.length === 0) v1Queue = planMctsTurn(env.state, seat);
      intent = v1Queue.shift() ?? { intentType: 'SWITCH_PHASE' };
    } else {
      d = await decide(sessOpp, env, temp, rng);
      intent = d.intent;
    }
    let chain = env.step(intent, seat);
    let applied: PlayerIntent = intent;
    if (chain.length === 0) {
      // 被拒：防御性强制切换；仍拒则计卡死
      applied = { intentType: 'SWITCH_PHASE' };
      chain = env.step(applied, seat);
      if (chain.length === 0) {
        stall++;
        if (stall >= 6) break;
        continue;
      }
      stall = 0;
    }
    appliedIntents.push({ intent: applied, fromSeat: seat });

    const recordThis = isModel || oppIsCur;
    if (recordThis && d) {
      const rw = stepReward(env, seat, chain, before);
      const phaseKey = before.phase;
      const segBoundary = prevPhase === null || prevPhase !== phaseKey ? 1 : 0;
      prevPhase = phaseKey;

      const meta = new Int16Array(META_DIM);
      meta[META_GATE] = d.gate;
      meta[META_CAND_IDX] = d.candIdx;
      meta[META_AMOUNT_BIN] = d.amountBin;
      meta[META_VALID] = 1;
      meta[META_SEG_BOUNDARY] = segBoundary;
      meta[META_PHASE] = phaseKey === 'ADD_POINT' ? 1 : 0;
      meta[META_SEAT] = seat;
      meta[META_GAE_CUT] = nextGaeCut ? 1 : 0;
      nextGaeCut = false;

      const view = env.observe();
      records.push({ obs: view.obs, meta, rl: new Float32Array([d.lg, d.lc, d.la, beta * rw.reward, d.value, 0]) });
      lastIdxBySeat.set(seat, records.length - 1);

      // reward ledger（§5.1）+ 事件切口判定（§5.2：原始 shaping 正项总分 > 30，不含负项）
      let pos = 0;
      for (const [k, v] of Object.entries(rw.items)) {
        items[k] = (items[k] ?? 0) + v;
        if (v > 0) pos += v;
        else shapingNeg += v;
      }
      shapingPos += pos;
      nextGaeCut = pos > 30;
    }
  }

  // 终局：记录方各自最后一拍累加终局奖励（±1000 原始量级）+ done
  for (const seat of [modelSeat, oppSeat]) {
    const idx = lastIdxBySeat.get(seat);
    if (idx !== undefined) {
      records[idx].rl[3] += terminalReward(env, seat);
      records[idx].rl[5] = 1;
    }
  }
  return {
    records,
    finished: env.state.finished || env.forcedEnd() !== null,
    steps: env.stepCount,
    appliedIntents,
    finalState: env.state,
    seed,
    shapingPos,
    shapingNeg,
    items,
  };
}

async function main(): Promise<void> {
  // CLI 参数（父进程 spawn 传入；也可独立运行）
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const TRAIN_ROOT = path.join(scriptDir, '..', '..');
  const ILPPO_ROOT = path.join(scriptDir, '..');
  const mapsDir = get('maps') ?? path.join(TRAIN_ROOT, 'maps');
  const modelPath = get('model') ?? path.join(ILPPO_ROOT, 'runs', 'ppo', 'weights', 'ppo.onnx');
  const outDir = get('out') ?? path.join(ILPPO_ROOT, 'runs', 'ppo', 'rollout-000001');
  const start = getNum('start', 0);
  const count = getNum('count', 1);
  const temp = getNum('temp', 1.0);
  const beta = getNum('beta', 0.9);
  const seed = getNum('seed', 0);
  const v1Ratio = getNum('v1-ratio', 0.3);
  const v1Weights = get('v1-weights') ?? 'v45';
  const snapshotDir = get('snapshot-dir') ?? path.join(ILPPO_ROOT, 'runs', 'ppo', 'snapshots');
  const logJson = process.argv.includes('--log-json');
  const games = Array.from({ length: count }, (_, i) => start + i);

  const mapFiles = readdirSync(mapsDir).filter((f) => f.endsWith('.json')).sort();
  const snapshotPaths = existsSync(snapshotDir)
    ? readdirSync(snapshotDir).filter((f) => f.endsWith('.onnx')).sort().slice(-10).map((f) => path.join(snapshotDir, f))
    : [];
  const v1Enabled = v1Ratio > 0;
  const v1WeightsPath = v1Enabled ? path.join(WEIGHTS_DIR, `${v1Weights}.json`) : null;
  if (v1Enabled && !existsSync(v1WeightsPath!)) throw new Error(`v1 权重文件不存在: ${v1WeightsPath}`);

  const input: WorkerInput = {
    modelPath,
    snapshotPaths,
    v1Enabled,
    v1WeightsPath,
    mapsDir,
    mapFiles,
    games,
    temp,
    beta,
    seed,
    outDir,
    logJson,
    v1Ratio,
  };
  void input;
  mkdirSync(outDir, { recursive: true });

  if (v1Enabled) {
    if (!v1WeightsPath) throw new Error('v1 对手模式需要 v1-weights 路径');
    const wf = path.resolve(v1WeightsPath);
    initMctsWeights((JSON.parse(readFileSync(wf, 'utf8')) as { weights: Parameters<typeof initMctsWeights>[0] }).weights);
  }

  const sessCur = await ort.InferenceSession.create(modelPath, { executionProviders: ['cpu'] });
  const snapSessions = new Map<string, ort.InferenceSession>();
  for (const p of snapshotPaths) {
    snapSessions.set(p, await ort.InferenceSession.create(p, { executionProviders: ['cpu'] }));
  }
  const snapshotList = snapshotPaths.slice();

  const v1Cut = Math.round(v1Ratio * 10); // 0.3 → g%10 < 3
  for (const g of games) {
    const map = JSON.parse(readFileSync(path.join(mapsDir, mapFiles[g % mapFiles.length]), 'utf8')) as MapFullData;
    const gameId = `ppo-${seed}-${g}`;
    const rng = perGameRng(seed, g);
    const mode: 'self' | 'v1' = v1Enabled && g % 10 < v1Cut ? 'v1' : 'self';
    const modelSeat = g % 2 === 0 ? 1 : 2;
    let oppV1 = false;
    let sessOpp = sessCur;
    if (mode === 'v1') {
      oppV1 = true;
    } else if (snapshotList.length > 0) {
      const p = snapshotList[Math.floor(rng() * snapshotList.length)];
      sessOpp = snapSessions.get(p)!;
    }
    const res = await playOne(sessCur, sessOpp, oppV1, map, gameId, temp, beta, rng, modelSeat);
    writeGame(outDir, g, res.records);
    if (logJson) {
      writeGameJsonLog(outDir, g, map, gameId, res.seed, { stepTime: 30, gameTime: 600, additionalTime: 10 },
        [
          { seat: 1, playerId: 900001, isAI: false },
          { seat: 2, playerId: 900002, isAI: false },
        ],
        res.appliedIntents,
        res.finalState,
      );
    }
    const result: WorkerResult = {
      g,
      mode,
      steps: res.steps,
      finished: res.finished,
      forced: res.steps >= FORCED_END_STEPS,
      shapingPos: res.shapingPos,
      shapingNeg: res.shapingNeg,
      items: res.items,
    };
    process.stdout.write(JSON.stringify(result) + '\n');
  }
}

main().catch((err) => {
  console.error('[ppo-rollout-worker] 失败:', err);
  process.exit(1);
});
