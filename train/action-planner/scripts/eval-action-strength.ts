// eval-action-strength.ts — 固定决策点上的「ACTION 计划质量」配对评测。
//
// 每个决策点：A=当前 planner，B=v1 MCTS(30 sims) 行动段；两侧用同一个 ADD_POINT 评价器收尾，
// 然后用固定配置的 v1 MCTS 当独立裁判给两个边界局面打分（不同权重版本，减少同源偏置）。
// 用法: npx tsx action-planner/scripts/eval-action-strength.ts <suite.jsonl> <model.onnx> \
//         [--judge-sims=60] [--judge-version=45] [--budget=1500] [--limit=0] [--out=report.json]
import { readFileSync, writeFileSync } from 'node:fs';
import { applyIntent } from '@dl/shared';
import type { GameState, PlayerIntent } from '@dl/shared';
import { planAction } from '../lib/search.js';
import { OnnxActionPolicy } from '../lib/onnx-policy.js';
import { AllocationPotentialEvaluator } from '../lib/value.js';
import { mctsDecide } from '../../v1/lib/mcts.js';
import { loadWeightRange } from '../../v1/lib/weights.js';
import { WEIGHTS_DIR } from '../../v1/lib/paths.js';
import type { TeWeights } from '../../v1/lib/eval.js';

const suiteFile = process.argv[2];
const modelFile = process.argv[3];
if (!suiteFile || !modelFile) throw new Error('usage: eval-action-strength.ts <suite.jsonl> <model.onnx> [--judge-sims=] [--judge-version=] [--budget=] [--limit=] [--out=]');
const arg = (name: string): string | undefined => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : undefined;
};
const judgeSims = Number(arg('judge-sims') ?? 60);
const judgeVersion = Number(arg('judge-version') ?? 45);
const budget = Number(arg('budget') ?? 1500);
const limit = Number(arg('limit') ?? 0);
const outFile = arg('out');
const rowsFile = arg('rows');

const PLAN_WEIGHTS = loadWeightRange(WEIGHTS_DIR, 65, 65)[0]!.weights as TeWeights;
const JUDGE_WEIGHTS = loadWeightRange(WEIGHTS_DIR, judgeVersion, judgeVersion)[0]!.weights as TeWeights;
const TURN_PLAN = { action: { candidates: 3, maxChainsPerOrigin: 2, maxLeaves: 30, maxApplies: 3000 } };

interface Entry {
  gameId: string;
  mapId: string;
  phaseIndex: number;
  seat: number;
  turn: number;
  humanIntents: number;
  startState: GameState;
}
const suite: Entry[] = readFileSync(suiteFile, 'utf8')
  .split('\n')
  .filter((line) => line.trim())
  .map((line) => JSON.parse(line) as Entry);
const decisions = limit > 0 ? suite.slice(0, limit) : suite;

const policy = await OnnxActionPolicy.load(modelFile);
const continuation = new AllocationPotentialEvaluator({ maxPlans: 32 });

type ApplyStats = { rejects: number; intents: number };
function applyTurn(state: GameState, seat: number, intents: PlayerIntent[], stats: ApplyStats): GameState {
  let cur = state;
  for (const intent of intents) {
    if (cur.finished || cur.currentSeat !== seat || cur.phase !== 'ACTION') break;
    const r = applyIntent(cur, { actor: { kind: 'PLAYER', seat }, intent });
    if (!r.ok) { stats.rejects++; break; }
    cur = r.state;
    stats.intents++;
  }
  if (cur.finished) return cur;
  if (cur.currentSeat === seat && cur.phase === 'ACTION') {
    const r = applyIntent(cur, { actor: { kind: 'PLAYER', seat }, intent: { intentType: 'SWITCH_PHASE' } });
    if (!r.ok) stats.rejects++; else cur = r.state;
  }
  if (!cur.finished && cur.currentSeat === seat && cur.phase === 'ADD_POINT') {
    const plan = continuation.evaluate(cur, seat).representativePlan ?? [];
    for (const intent of plan) {
      if (cur.finished || cur.currentSeat !== seat || cur.phase !== 'ADD_POINT') break;
      const r = applyIntent(cur, { actor: { kind: 'PLAYER', seat }, intent });
      if (!r.ok) { stats.rejects++; break; }
      cur = r.state;
    }
    if (!cur.finished && cur.currentSeat === seat && cur.phase === 'ADD_POINT') {
      const r = applyIntent(cur, { actor: { kind: 'PLAYER', seat }, intent: { intentType: 'SWITCH_PHASE' } });
      if (!r.ok) stats.rejects++; else cur = r.state;
    }
  }
  return cur;
}

function judgeValue(state: GameState, seat: number): number {
  if (state.finished) {
    const force = state.forces.find((item) => item.seat === seat);
    const team = state.winningTeam;
    if (!force || team === null || team < 0) return 0;
    return force.team === team ? 1e6 : -1e6;
  }
  // 边界局面通常已轮到对手；用对手视角跑裁判，再取负（negamax）。
  const rootSeat = state.currentSeat;
  const decision = mctsDecide(state, rootSeat, JUDGE_WEIGHTS, {
    simulations: judgeSims, mode: 'argmax', temperature: 0, turnPlan: TURN_PLAN,
  });
  let picked = -1;
  for (let i = 0; i < decision.visits.length; i++) {
    if (picked < 0 || decision.visits[i]! > decision.visits[picked]! || (decision.visits[i] === decision.visits[picked] && decision.meanValues[i]! > decision.meanValues[picked]!)) picked = i;
  }
  const rootValue = picked >= 0 && decision.visits[picked]! > 0 ? decision.meanValues[picked]! : 0;
  // 裁判从 currentSeat 视角给分；若边界仍是我方回合则直接取，否则取负。
  return rootSeat === seat ? rootValue : -rootValue;
}

const baselineIntents = (state: GameState, seat: number): PlayerIntent[] =>
  mctsDecide(state, seat, PLAN_WEIGHTS, { simulations: 30, mode: 'argmax', temperature: 0, turnPlan: TURN_PLAN }).plan.actionIntents;

interface ArmResult { judge: number; stats: ApplyStats; planMs: number; incomplete: boolean; planIntents: number }
type Row = { entry: Entry; baseline: ArmResult; policy: ArmResult; value: ArmResult };
const rows: Row[] = [];
const started = Date.now();

for (let index = 0; index < decisions.length; index++) {
  const entry = decisions[index]!;
  const seat = entry.startState.currentSeat;

  const baseStats: ApplyStats = { rejects: 0, intents: 0 };
  const baseIntents = baselineIntents(entry.startState, seat);
  const baseBoundary = applyTurn(entry.startState, seat, baseIntents, baseStats);
  const baseline: ArmResult = {
    judge: judgeValue(baseBoundary, seat), stats: baseStats, planMs: 0,
    incomplete: false, planIntents: baseIntents.length,
  };

  const runArm = async (terminalSelection: 'heuristic' | 'learned'): Promise<ArmResult> => {
    const t0 = Date.now();
    const planned = await planAction(entry.startState, {
      mode: 'beam',
      beamWidth: 4,
      policy: (observation) => policy.choose(observation),
      valueBatch: terminalSelection === 'learned' ? (states, valueSeat) => policy.values(states, valueSeat) : undefined,
      terminalSelection,
      completeAfterBudget: true,
      budget: { maxDepth: 100, maxNodes: 200, maxApplyCalls: budget },
    });
    const planMs = Date.now() - t0;
    const stats: ApplyStats = { rejects: 0, intents: 0 };
    const boundary = applyTurn(entry.startState, seat, planned.intents, stats);
    return {
      judge: judgeValue(boundary, seat), stats, planMs,
      incomplete: !planned.diagnostics.searchComplete, planIntents: planned.intents.length,
    };
  };
  const policyArm = await runArm('heuristic');
  const valueArm = await runArm('learned');
  rows.push({ entry, baseline, policy: policyArm, value: valueArm });

  if ((index + 1) % 25 === 0 || index + 1 === decisions.length) {
    console.log(`[progress] ${index + 1}/${decisions.length} ${((Date.now() - started) / 1000).toFixed(0)}s`);
  }
}

// ---------- 统计 ----------
let seed = 1234567;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
function bootstrapMeanCI(xs: number[], samples = 2000): [number, number] {
  if (xs.length === 0) return [NaN, NaN];
  const means: number[] = [];
  for (let s = 0; s < samples; s++) {
    let sum = 0;
    for (let i = 0; i < xs.length; i++) sum += xs[Math.floor(rnd() * xs.length)]!;
    means.push(sum / xs.length);
  }
  means.sort((a, b) => a - b);
  return [means[Math.floor(0.025 * means.length)]!, means[Math.floor(0.975 * means.length)]!];
}
function compare(armOf: (row: Row) => ArmResult, refOf: (row: Row) => ArmResult = (row) => row.baseline): Record<string, unknown> {
  const deltas: number[] = [];
  let wins = 0, ties = 0, losses = 0;
  const byTurn: Record<string, { n: number; wins: number; ties: number; losses: number; meanDelta: number }> = {};
  let planMs = 0, incomplete = 0, rejects = 0, planIntents = 0;
  for (const row of rows) {
    const arm = armOf(row);
    const delta = arm.judge - refOf(row).judge;
    deltas.push(delta);
    const bucket = row.entry.turn <= 4 ? '1-4' : row.entry.turn <= 8 ? '5-8' : row.entry.turn <= 12 ? '9-12' : '13+';
    const b = byTurn[bucket] ?? (byTurn[bucket] = { n: 0, wins: 0, ties: 0, losses: 0, meanDelta: 0 });
    b.n++;
    b.meanDelta += delta;
    if (delta > 1e-9) { wins++; b.wins++; }
    else if (delta < -1e-9) { losses++; b.losses++; }
    else { ties++; b.ties++; }
    planMs += arm.planMs;
    if (arm.incomplete) incomplete++;
    rejects += arm.stats.rejects;
    planIntents += arm.planIntents;
  }
  for (const b of Object.values(byTurn)) b.meanDelta /= b.n;
  const decided = wins + losses;
  const sortedDeltas = [...deltas].sort((a, b) => a - b);
  const medianDelta = sortedDeltas.length ? sortedDeltas[Math.floor(sortedDeltas.length / 2)]! : NaN;
  const terminalOutliers = deltas.filter((d) => Math.abs(d) >= 1e5).length;
  const [lo, hi] = bootstrapMeanCI(deltas);
  return {
    decisions: rows.length,
    wins, ties, losses,
    winRateDecided: decided > 0 ? wins / decided : NaN,
    meanDelta: mean(deltas),
    medianDelta,
    meanDeltaCI: [lo, hi],
    terminalOutliers,
    byTurn,
    plan: {
      avgMs: planMs / Math.max(1, rows.length),
      incompleteRate: incomplete / Math.max(1, rows.length),
      rejects,
      avgIntents: planIntents / Math.max(1, rows.length),
    },
  };
}

const report = {
  suite: suiteFile,
  model: modelFile,
  judge: { sims: judgeSims, version: judgeVersion },
  planBudget: budget,
  decisions: rows.length,
  elapsedSeconds: (Date.now() - started) / 1000,
  arms: {
    policy: compare((row) => row.policy),
    value: compare((row) => row.value),
  },
  secondary: {
    valueVsPolicy: compare((row) => row.value, (row) => row.policy),
  },
  meanJudge: {
    baseline: mean(rows.map((row) => row.baseline.judge)),
    policy: mean(rows.map((row) => row.policy.judge)),
    value: mean(rows.map((row) => row.value.judge)),
  },
};
if (rowsFile) {
  writeFileSync(rowsFile, rows.map((row) => JSON.stringify({
    gameId: row.entry.gameId, turn: row.entry.turn, seat: row.entry.seat,
    judgeB: row.baseline.judge, judgePolicy: row.policy.judge, judgeValue: row.value.judge,
    deltaPolicy: row.policy.judge - row.baseline.judge, deltaValue: row.value.judge - row.baseline.judge,
    deltaValueVsPolicy: row.value.judge - row.policy.judge,
    planMsPolicy: row.policy.planMs, planMsValue: row.value.planMs,
    intentsPolicy: row.policy.planIntents, intentsValue: row.value.planIntents,
    incompletePolicy: row.policy.incomplete, incompleteValue: row.value.incomplete,
    rejects: row.policy.stats.rejects + row.value.stats.rejects,
  })).join('\n') + '\n');
}
if (outFile) writeFileSync(outFile, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
