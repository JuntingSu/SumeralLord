// il-eval.ts — 200 局 × 3 对手评估（eval-maps 图集）
//
// 场景：
//   a = v1 MCTS（模仿对象）：train/v1/lib/online.ts planMctsTurn + 指定权重（默认 v45）
//   b = 规则 AI：@dl/shared planAiTurn 难度 1
//   c = random：随机合法动作
// 规则：il-ppo 环境（ILPPOEnv），500 步强制终结（>2 倍连兵判胜，与 il-ppo 训练/验收同口径）
//
// 统计：
//   ① 总胜负平  ② 步数上限局占比  ③ 上限局胜负平  ④ 先后手胜率  ⑤ 先后手上限占比
//   ⑥ 平均总兵力曲线（每个我方回合结束时我方总兵力 = 我方所有地块兵力之和；survivor mean，附每回合样本数）
//
// 输出（默认 runs/eval/）：
//   eval-{a,b,c}-games.csv  逐局明细（逐局追加写，中断可保留已完成部分）
//   eval-stats.csv          表①-⑤（每场景一行）
//   eval-curve.csv          表⑥（行 = 我方回合序号，列 = 场景平均总兵力 + 样本数）
//   eval-curve.png          平均总兵力曲线图（matplotlib 渲染）
//
// 用法：
//   npx tsx il-ppo/scripts/il-eval.ts [--games 200] [--v1-weights v45] [--scenario a|b|c|all]
//   npx tsx il-ppo/scripts/il-eval.ts --finalize   # 仅由已有明细表汇总 + 出图（中断后恢复）
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import * as ort from 'onnxruntime-node';
import { initState, planAiTurn } from '@dl/shared';
import type { MapFullData, PlayerIntent, GameState } from '@dl/shared';
import { ILPPOEnv, FORCED_END_STEPS } from '../env/env.js';
import { writeGameJsonLog, type AppliedIntent } from '../env/jsonlog.js';
import { enumCandidates } from '../env/tensorizer.js';
import type { QuantizedObs } from '../env/tensorizer.js';
import { CAND_CAP, CAND_DIM, AMOUNT_BINS, NET_FEATURES } from '../env/format.js';
import { initMctsWeights, planMctsTurn } from '../../v1/lib/online.js';
import { WEIGHTS_DIR } from '../../v1/lib/paths.js';

const TRAIN_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ILPPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

const SCENARIOS: Record<string, { label: string; v1: boolean }> = {
  a: { label: 'a: v1 MCTS', v1: true },
  b: { label: 'b: 规则 AI', v1: false },
  c: { label: 'c: random', v1: false },
};

function get(key: string): string | undefined {
  const i = process.argv.indexOf(`--${key}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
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

/** 模型决策（v3 双池 argmax）；usedBins：当前加点阶段模型已用档位（硬性排除重复） */
async function modelDecision(sess: ort.InferenceSession, env: ILPPOEnv, usedBins: Map<number, number[]>): Promise<PlayerIntent | null> {
  if (env.state.phase === 'ACTION') usedBins.clear();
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

/** 随机对手：单拍随机合法动作 */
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

/** 我方总兵力：所有属于该势力的地块兵力之和（点数曲线口径 = 总兵力） */
function totalStrengthOf(env: ILPPOEnv, seat: number): number {
  let sum = 0;
  for (const t of env.state.tiles) {
    const s = t.soldier;
    if (s && s.owner === seat) sum += s.strength;
  }
  return sum;
}

interface GameRecord {
  game: number;
  map: string;
  modelSeat: number;
  finished: boolean;
  capHit: boolean;
  /** 模型视角：W/L/T；未走完 = '-' */
  result: 'W' | 'L' | 'T' | '-';
  steps: number;
  /** 我方回合结束时总兵力序列（第 i 个我方回合） */
  strength: number[];
}

const GAME_CSV_HEADER = 'game,map,modelSeat,finished,capHit,result,steps,modelTurns,strength';

function recordToCsv(r: GameRecord): string {
  return `${r.game},${r.map},${r.modelSeat},${r.finished ? 1 : 0},${r.capHit ? 1 : 0},${r.result},${r.steps},${r.strength.length},${r.strength.join(';')}`;
}

function readRecords(p: string): GameRecord[] {
  const lines = readFileSync(p, 'utf8').trim().split('\n').slice(1);
  return lines
    .filter((l) => l.trim().length > 0)
    .map((l) => {
      const f = l.split(',');
      return {
        game: Number(f[0]),
        map: f[1],
        modelSeat: Number(f[2]),
        finished: f[3] === '1',
        capHit: f[4] === '1',
        result: f[5] as GameRecord['result'],
        steps: Number(f[6]),
        strength: f[8].length > 0 ? f[8].split(';').map(Number) : [],
      };
    });
}

async function playOne(
  sess: ort.InferenceSession,
  map: MapFullData,
  mapName: string,
  gameId: string,
  modelSeat: number,
  scenario: string,
  rng: () => number,
): Promise<GameRecord & { appliedIntents: AppliedIntent[]; finalState: GameState; seed: string }> {
  const seatAssignments = [
    { seat: 1, playerId: 900001, isAI: false },
    { seat: 2, playerId: 900002, isAI: false },
  ];
  const seed = gameId;
  const { state } = initState({
    map,
    seatAssignments,
    seed,
    timeSettings: { stepTime: 30, gameTime: 600, additionalTime: 10 },
  });
  const env = ILPPOEnv.fromState(state);
  const strength: number[] = [];
  const appliedIntents: AppliedIntent[] = [];
  const usedBins = new Map<number, number[]>(); // 模型当前加点阶段已用档位
  let queue: PlayerIntent[] | null = null; // 对手整回合计划（v1/规则 AI 共用）
  let stall = 0;
  let lastSeat: number | null = null;

  while (!env.state.finished && env.stepCount < FORCED_END_STEPS) {
    const seat = env.state.currentSeat;
    // 我方回合结束：上一拍是模型、现在轮到对手 → 记录回合末总兵力
    if (lastSeat === modelSeat && seat !== modelSeat) strength.push(totalStrengthOf(env, modelSeat));

    let intent: PlayerIntent | null;
    if (seat === modelSeat) {
      queue = null;
      intent = await modelDecision(sess, env, usedBins);
    } else if (scenario === 'c') {
      intent = randomDecision(env, rng);
    } else {
      if (queue === null || queue.length === 0) {
        if (scenario === 'a') {
          queue = planMctsTurn(env.state, seat);
        } else {
          const plan = planAiTurn(env.state, seat);
          queue = plan.kind === 'intents' ? plan.intents : [];
        }
      }
      intent = queue.shift() ?? { intentType: 'SWITCH_PHASE' };
    }

    const chain = intent ? env.step(intent, seat) : [];
    if (chain.length === 0) {
      // 被拒（状态不变）：v1 在线语义为丢弃该意图；连续卡死则防御性强制切换，6 次放弃本局
      stall++;
      if (stall >= 6) break;
      if (stall >= 3) {
        const chain2 = env.step({ intentType: 'SWITCH_PHASE' }, seat);
        if (chain2.length > 0) appliedIntents.push({ intent: { intentType: 'SWITCH_PHASE' }, fromSeat: seat });
      }
    } else {
      stall = 0;
      appliedIntents.push({ intent: intent!, fromSeat: seat });
      // 模型加点执行成功 → 记录已用档位（每兵每档至多一次）
      if (seat === modelSeat && intent?.intentType === 'ADD_POINT') {
        const arr = usedBins.get(intent.coordinate) ?? [];
        arr.push(AMOUNT_BINS.indexOf(intent.amount as (typeof AMOUNT_BINS)[number]));
        usedBins.set(intent.coordinate, arr);
      }
    }
    lastSeat = seat;
  }
  // 局末若最后一方是模型（终局发生在模型回合内）→ 补记该回合末总兵力
  if (lastSeat === modelSeat) strength.push(totalStrengthOf(env, modelSeat));

  const fe = env.forcedEnd();
  const res = fe ?? env.result();
  const finished = env.state.finished || fe !== null;
  let result: GameRecord['result'] = '-';
  if (finished) {
    result = res ? (res.tie ? 'T' : res.winningSeat === modelSeat ? 'W' : 'L') : '-';
  }
  return {
    game: 0,
    map: mapName,
    modelSeat,
    finished,
    capHit: fe !== null,
    result,
    steps: env.stepCount,
    strength,
    appliedIntents,
    finalState: env.state,
    seed,
  };
}

function writeStats(data: Record<string, GameRecord[]>, outDir: string): void {
  const header = '场景,总局数,未走完,胜,负,平,步数上限占比,上限局胜,上限局负,上限局平,先手胜率,后手胜率,先手上限占比,后手上限占比';
  const rows: string[] = [header];
  for (const sc of ['a', 'b', 'c']) {
    const rs = data[sc];
    if (!rs || rs.length === 0) continue;
    const games = rs.length;
    const wins = rs.filter((r) => r.result === 'W').length;
    const losses = rs.filter((r) => r.result === 'L').length;
    const ties = rs.filter((r) => r.result === 'T').length;
    const unfinished = games - wins - losses - ties;
    const cap = rs.filter((r) => r.capHit);
    const s1 = rs.filter((r) => r.modelSeat === 1);
    const s2 = rs.filter((r) => r.modelSeat === 2);
    const fmt = (x: number) => x.toFixed(4);
    const rate = (w: number, n: number) => (n === 0 ? '' : fmt(w / n));
    rows.push(
      `${sc},${games},${unfinished},${wins},${losses},${ties},${fmt(cap.length / games)},${cap.filter((r) => r.result === 'W').length},${cap.filter((r) => r.result === 'L').length},${cap.filter((r) => r.result === 'T').length},${rate(s1.filter((r) => r.result === 'W').length, s1.length)},${rate(s2.filter((r) => r.result === 'W').length, s2.length)},${rate(s1.filter((r) => r.capHit).length, s1.length)},${rate(s2.filter((r) => r.capHit).length, s2.length)}`,
    );
  }
  writeFileSync(path.join(outDir, 'eval-stats.csv'), '\ufeff' + rows.join('\n') + '\n');
  console.log('[il-eval] 表①-⑤ -> eval-stats.csv');
}

function writeCurve(data: Record<string, GameRecord[]>, outDir: string): void {
  const maxTurns = Math.max(
    0,
    ...Object.values(data)
      .flat()
      .map((r) => r.strength.length),
  );
  const header = '我方回合,场景a平均总兵力,场景a局数,场景b平均总兵力,场景b局数,场景c平均总兵力,场景c局数';
  const rows: string[] = [header];
  for (let t = 1; t <= maxTurns; t++) {
    const cells: string[] = [String(t)];
    for (const sc of ['a', 'b', 'c']) {
      const rs = (data[sc] ?? []).filter((r) => r.strength.length >= t);
      if (rs.length === 0) {
        cells.push('', '0');
      } else {
        const avg = rs.reduce((s, r) => s + r.strength[t - 1], 0) / rs.length;
        cells.push(avg.toFixed(3), String(rs.length));
      }
    }
    rows.push(cells.join(','));
  }
  writeFileSync(path.join(outDir, 'eval-curve.csv'), '\ufeff' + rows.join('\n') + '\n');
  console.log('[il-eval] 表⑥ -> eval-curve.csv');
}

function renderPng(curveCsv: string, outPng: string): void {
  const script = path.join(ILPPO_ROOT, 'python', 'eval_plot.py');
  if (!existsSync(script)) {
    console.error(`[il-eval] 绘图脚本缺失（跳过 PNG）：${script}`);
    return;
  }
  execFileSync('python', [script, curveCsv, outPng], { stdio: 'inherit' });
  console.log(`[il-eval] 曲线图 -> ${outPng}`);
}

async function main(): Promise<void> {
  const games = Number(get('games') ?? '200');
  const v1Weights = get('v1-weights') ?? 'v45';
  const scenarioArg = get('scenario') ?? 'all';
  const finalize = process.argv.includes('--finalize');
  const logJson = process.argv.includes('--log-json');
  const outDir = get('out') ?? path.join(ILPPO_ROOT, 'runs', 'eval');
  mkdirSync(outDir, { recursive: true });

  // v1 MCTS 权重（模仿对象）
  const wf = path.join(WEIGHTS_DIR, `${v1Weights}.json`);
  if (!existsSync(wf)) throw new Error(`v1 权重文件不存在: ${wf}`);
  initMctsWeights((JSON.parse(readFileSync(wf, 'utf8')) as { weights: Parameters<typeof initMctsWeights>[0] }).weights);
  console.log(`[il-eval] v1 权重: ${v1Weights}.json`);

  if (!finalize) {
    const modelPath = get('model') ?? path.join(ILPPO_ROOT, 'runs', 'weights', 'il-model.onnx');
    const mapsDir = get('maps') ?? path.join(TRAIN_ROOT, 'eval-maps');
    const mapFiles = readdirSync(mapsDir).filter((f) => f.endsWith('.json')).sort();
    if (mapFiles.length === 0) throw new Error(`地图目录为空: ${mapsDir}`);
    console.log(`[il-eval] 模型=${modelPath} 地图=${mapFiles.length} 张（${mapsDir}） 每场景 ${games} 局`);

    const sess = await ort.InferenceSession.create(modelPath, { executionProviders: ['cpu'] });
    // 快场景先行：中断时保留已完成部分（c → b → a）
    const scenarios = scenarioArg === 'all' ? ['c', 'b', 'a'] : [scenarioArg];
    for (const sc of scenarios) {
      const csvPath = path.join(outDir, `eval-${sc}-games.csv`);
      writeFileSync(csvPath, GAME_CSV_HEADER + '\n');
      const rng = mulberry32(0);
      const t0 = Date.now();
      for (let g = 0; g < games; g++) {
        const map = JSON.parse(readFileSync(path.join(mapsDir, mapFiles[g % mapFiles.length]), 'utf8')) as MapFullData;
        const modelSeat = g % 2 === 0 ? 1 : 2; // 先后手轮换，各半
        const rec = await playOne(sess, map, mapFiles[g % mapFiles.length], `eval-${sc}-${g}`, modelSeat, sc, rng);
        rec.game = g;
        if (logJson) {
          writeGameJsonLog(
            outDir,
            sc === 'c' ? g : sc === 'b' ? games + g : games * 2 + g,
            map,
            `eval-${sc}-${g}`,
            rec.seed,
            { stepTime: 30, gameTime: 600, additionalTime: 10 },
            [
              { seat: 1, playerId: 900001, isAI: false },
              { seat: 2, playerId: 900002, isAI: false },
            ],
            rec.appliedIntents,
            rec.finalState,
          );
        }
        appendFileSync(csvPath, recordToCsv(rec) + '\n');
        if ((g + 1) % 25 === 0) {
          console.log(`[il-eval] ${sc} ${g + 1}/${games} 耗时=${((Date.now() - t0) / 1000).toFixed(0)}s`);
        }
      }
      console.log(`[il-eval] ${sc} 完成 ${games} 局 耗时=${((Date.now() - t0) / 1000).toFixed(0)}s`);
    }
  }

  const data: Record<string, GameRecord[]> = {};
  for (const sc of ['a', 'b', 'c']) {
    const p = path.join(outDir, `eval-${sc}-games.csv`);
    if (existsSync(p)) data[sc] = readRecords(p);
  }
  if (Object.keys(data).length === 0) {
    console.error('[il-eval] 无明细表可汇总');
    return;
  }
  writeStats(data, outDir);
  writeCurve(data, outDir);
  renderPng(path.join(outDir, 'eval-curve.csv'), path.join(outDir, 'eval-curve.png'));
}

main().catch((err) => {
  console.error('[il-eval] 失败:', err);
  process.exit(1);
});
