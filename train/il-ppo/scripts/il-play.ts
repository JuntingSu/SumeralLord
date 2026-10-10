// il-play.ts — IL 自由对弈检查（判据②"能走完" + 评估基础）
//
// 模型（ONNX，argmax 解码）vs 对手，独立走完整局：
//   - 能走完率（不卡死、走到终局）
//   - 胜率（halfRate = 胜 + 平×0.5）
//   - 动作类型分布（自由对弈下的四类比例）
//   - 平均局拍数（500 步强制终结同规则）
// 对手：random（随机合法动作，快）或 rule（v1 planAiTurn 难度 1，MCTS 慢）。
//
// 用法：npx tsx il-ppo/scripts/il-play.ts [--model ../runs/weights/il-model.onnx] [--games 20]
//       [--opponent random|rule] [--seed 0] [--maps ../maps]
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ort from 'onnxruntime-node';
import { initState, planAiTurn } from '@dl/shared';
import type { MapFullData, PlayerIntent, GameState } from '@dl/shared';
import { ILPPOEnv, FORCED_END_STEPS } from '../env/env.js';
import { enumCandidates } from '../env/tensorizer.js';
import type { QuantizedObs } from '../env/tensorizer.js';
import { CAND_CAP, CAND_DIM, AMOUNT_BINS, NET_FEATURES } from '../env/format.js';

function get(key: string): string | undefined {
  const i = process.argv.indexOf(`--${key}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const TRAIN_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ILPPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

const modelPath = get('model') ?? path.join(ILPPO_ROOT, 'runs', 'weights', 'il-model.onnx');
const mapsDir = get('maps') ?? path.join(TRAIN_ROOT, 'maps');
const nGames = Number(get('games') ?? '20');
const opponent = get('opponent') ?? 'random';
const seed = Number(get('seed') ?? '0');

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

/** 单拍观测 → ONNX 输入（T=1） */
function feedsFromObs(obs: QuantizedObs): Record<string, ort.Tensor> {
  const d255 = (a: Uint8Array): number[] => Array.from(a, (v) => v / 255);
  return {
    scalar: new ort.Tensor('float32', d255(obs.scalar), [1, 1, 32]),
    force: new ort.Tensor('float32', d255(obs.force), [1, 1, 8, 8]),
    net: new ort.Tensor('float32', d255(obs.net), [1, 1, 4, NET_FEATURES]),
    spatial: new ort.Tensor('float32', d255(obs.spatial), [1, 1, 18, 15, 17]),
    events: new ort.Tensor('float32', d255(obs.events), [1, 1, 16, 22]),
    prev: new ort.Tensor('float32', d255(obs.prev), [1, 1, 12]),
    cand: new ort.Tensor('float32', d255(obs.cand), [1, 1, CAND_CAP, CAND_DIM]),
  };
}

/** 模型决策（v3 双池 argmax）：返回意图（null = 异常）。
 *  usedBins：当前加点阶段模型已用档位（每兵每档至多一次，推理侧硬性排除已用组合）。 */
async function modelDecision(
  sess: ort.InferenceSession,
  env: ILPPOEnv,
  usedBins: Map<number, number[]>,
): Promise<PlayerIntent | null> {
  if (env.state.phase === 'ACTION') usedBins.clear(); // 加点阶段结束
  const all = enumCandidates(env.state, env.geo, usedBins); // 已用档位由枚举内部排除（每兵每档至多一次）
  const view = env.observe(all.slice(0, CAND_CAP));
  const out = await sess.run(feedsFromObs(view.obs));
  const candL = (env.state.phase === 'ADD_POINT' ? out['cand_P'] : out['cand_A']).data as Float32Array;

  let bestC = 0;
  for (let c = 1; c < CAND_CAP; c++) {
    if (Number.isFinite(candL[c]) && candL[c] > candL[bestC]) bestC = c;
  }
  const c = view.candidates[bestC];
  if (!c || c.kind === 'SWITCH') return { intentType: 'SWITCH_PHASE' };
  if (env.state.phase === 'ADD_POINT') {
    return { intentType: 'ADD_POINT', coordinate: c.from, amount: AMOUNT_BINS[c.amountBin] };
  }
  return c.kind === 'MOVE'
    ? { intentType: 'MOVE', from: c.from, to: c.to }
    : { intentType: 'ATTACK', from: c.from, to: c.to };
}

/** 随机对手决策 */
function randomDecision(env: ILPPOEnv, rng: () => number): PlayerIntent {
  const all = enumCandidates(env.state, env.geo);
  if (all.length === 0) return { intentType: 'SWITCH_PHASE' };
  const c = all[Math.floor(rng() * all.length)];
  if (env.state.phase === 'ADD_POINT') {
    const points = env.state.forces.find((f) => f.seat === env.state.currentSeat)?.points ?? 0;
    if (points <= 0) return { intentType: 'SWITCH_PHASE' };
    const amount = 1 + Math.floor(rng() * Math.min(points, 5));
    return { intentType: 'ADD_POINT', coordinate: c.from, amount };
  }
  return c.kind === 'MOVE'
    ? { intentType: 'MOVE', from: c.from, to: c.to }
    : { intentType: 'ATTACK', from: c.from, to: c.to };
}

interface GameResult {
  gameId: string;
  mapId: string;
  finished: boolean;
  forced: boolean;
  winner: number;
  steps: number;
  modelSeat: number;
  modelWon: boolean | null;
  dist: { MOVE: number; ATTACK: number; ADD_POINT: number; SWITCH: number };
}

async function playOne(
  sess: ort.InferenceSession,
  map: MapFullData,
  gameId: string,
  rng: () => number,
): Promise<GameResult> {
  const modelSeat = rng() < 0.5 ? 1 : 2;
  const { state } = initState({
    map,
    seatAssignments: [
      { seat: 1, playerId: 900001, isAI: false },
      { seat: 2, playerId: 900002, isAI: false },
    ],
    seed: `play-${gameId}`,
    timeSettings: { stepTime: 30, gameTime: 600, additionalTime: 10 },
  });
  const env = ILPPOEnv.fromState(state);
  const dist = { MOVE: 0, ATTACK: 0, ADD_POINT: 0, SWITCH: 0 };
  const usedBins = new Map<number, number[]>();
  let forced = false;
  let stall = 0;

  while (!env.state.finished && env.stepCount < FORCED_END_STEPS) {
    const seat = env.state.currentSeat;
    let intent: PlayerIntent | null;
    if (seat === modelSeat) {
      intent = await modelDecision(sess, env, usedBins);
    } else if (opponent === 'rule') {
      const plan = planAiTurn(env.state, seat);
      if (plan.kind === 'skip') intent = { intentType: 'SWITCH_PHASE' };
      else intent = plan.intents[0] ?? { intentType: 'SWITCH_PHASE' };
    } else {
      intent = randomDecision(env, rng);
    }
    if (intent) {
      const key = intent.intentType === 'SWITCH_PHASE' ? 'SWITCH' : (intent.intentType as keyof typeof dist);
      if (key in dist) dist[key]++;
    }
    const chain = intent ? env.step(intent, seat) : [];
    if (chain.length === 0) {
      // 被拒（状态不变）：防御性强制切换，连续 6 次仍卡死则放弃本局
      stall++;
      if (process.env.IL_PLAY_DEBUG && stall <= 3) {
        console.log(`[debug] game=${gameId} seat=${seat} phase=${env.state.phase} 被拒意图:`, JSON.stringify(intent));
      }
      if (stall >= 6) break;
      if (stall >= 3) env.step({ intentType: 'SWITCH_PHASE' }, seat);
    } else {
      stall = 0;
      // 模型加点执行成功 → 记录已用档位（每兵每档至多一次）
      if (seat === modelSeat && intent?.intentType === 'ADD_POINT') {
        const arr = usedBins.get(intent.coordinate) ?? [];
        arr.push(AMOUNT_BINS.indexOf(intent.amount as (typeof AMOUNT_BINS)[number]));
        usedBins.set(intent.coordinate, arr);
      }
    }
  }
  const fe = env.forcedEnd();
  if (fe) forced = true;
  const res = fe ?? env.result();
  const winner = res ? res.winningSeat : 0;
  return {
    gameId,
    mapId: map.id ?? '?',
    finished: env.state.finished || forced,
    forced,
    winner,
    steps: env.stepCount,
    modelSeat,
    modelWon: res ? (res.tie ? null : winner === modelSeat) : null,
    dist,
  };
}

async function main(): Promise<void> {
  const sess = await ort.InferenceSession.create(modelPath, { executionProviders: ['cpu'] });
  const mapFiles = readdirSync(mapsDir)
    .filter((f) => f.endsWith('.json'))
    .sort();
  if (mapFiles.length === 0) throw new Error('地图目录为空');
  const rng = mulberry32(seed);
  console.log(`[il-play] 模型=${modelPath} 对手=${opponent} 局数=${nGames} seed=${seed}`);

  const results: GameResult[] = [];
  const t0 = Date.now();
  for (let i = 0; i < nGames; i++) {
    const map = JSON.parse(readFileSync(path.join(mapsDir, mapFiles[Math.floor(rng() * mapFiles.length)]), 'utf8')) as MapFullData;
    results.push(await playOne(sess, map, `play-${i}`, rng));
    if ((i + 1) % 5 === 0) {
      console.log(`[il-play] ${i + 1}/${nGames} 局 耗时=${((Date.now() - t0) / 1000).toFixed(0)}s`);
    }
  }

  const finished = results.filter((r) => r.finished).length;
  const wins = results.filter((r) => r.modelWon === true).length;
  const ties = results.filter((r) => r.modelWon === null).length;
  const halfRate = (wins + ties * 0.5) / Math.max(1, nGames);
  const steps = results.reduce((a, r) => a + r.steps, 0) / Math.max(1, results.length);
  const distSum = { MOVE: 0, ATTACK: 0, ADD_POINT: 0, SWITCH: 0 };
  for (const r of results) for (const k of Object.keys(distSum) as Array<keyof typeof distSum>) distSum[k] += r.dist[k];
  const dn = distSum.MOVE + distSum.ATTACK + distSum.ADD_POINT + distSum.SWITCH;

  const report = {
    model: modelPath,
    opponent,
    games: nGames,
    finishedGames: finished,
    finishedRate: finished / Math.max(1, nGames),
    halfRate,
    wins,
    ties,
    avgSteps: steps,
    actionDist: {
      MOVE: distSum.MOVE / dn,
      ATTACK: distSum.ATTACK / dn,
      ADD_POINT: distSum.ADD_POINT / dn,
      SWITCH: distSum.SWITCH / dn,
    },
  };
  const outPath = path.join(ILPPO_ROOT, 'runs', 'il-play-report.json');
  writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log('==================== IL 自由对弈 ====================');
  console.log(`完整走完: ${finished}/${nGames} (${(report.finishedRate * 100).toFixed(1)}%)`);
  console.log(`halfRate 胜率: ${(halfRate * 100).toFixed(1)}% (胜=${wins} 平=${ties})`);
  console.log(`平均步数: ${steps.toFixed(1)}`);
  console.log(`动作分布: MOVE=${(report.actionDist.MOVE * 100).toFixed(1)}% ATTACK=${(report.actionDist.ATTACK * 100).toFixed(1)}% ADD_POINT=${(report.actionDist.ADD_POINT * 100).toFixed(1)}% SWITCH=${(report.actionDist.SWITCH * 100).toFixed(1)}%`);
  console.log(`报告: ${outPath}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
