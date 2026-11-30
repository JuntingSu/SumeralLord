// 临时诊断：复现 controlled-action-only 的循环，逐回合打印状态迁移原因是何时丢的。
// 用法: npx tsx action-planner/scripts/temp-diag-action-only.ts <stub|mcts> <gameIndex> <maxIters>
import { applyIntent, initState } from '@dl/shared';
import type { GameState, MapFullData, PlayerIntent } from '@dl/shared';
import { MapPool } from '../../v1/lib/pool.js';
import { loadWeightRange } from '../../v1/lib/weights.js';
import { MAPS_DIR, WEIGHTS_DIR } from '../../v1/lib/paths.js';
import { mctsDecide } from '../../v1/lib/mcts.js';
import type { TeWeights } from '../../v1/lib/eval.js';
import { OnnxActionPolicy } from '../lib/onnx-policy.js';
import { planAction } from '../lib/search.js';

const mode = (process.argv[2] ?? 'stub') as 'stub' | 'mcts';
const gameIndex = Number(process.argv[3] ?? 0);
const maxIters = Number(process.argv[4] ?? 12);

const pool = new MapPool(MAPS_DIR);
const weights = loadWeightRange(WEIGHTS_DIR, 65, 65)[0].weights as TeWeights;
const policy = await OnnxActionPolicy.load('action-planner/action-pointer-v1.onnx');

async function newActionPlan(state: GameState): Promise<PlayerIntent[]> {
  const result = await planAction(state, {
    mode: 'beam',
    beamWidth: 4,
    policy: (observation) => policy.choose(observation),
    budget: { maxDepth: 100, maxNodes: 200, maxApplyCalls: 800 },
  });
  console.log(
    '    [planAction] intents=%d reason=%s complete=%s nodes=%d applies=%d rejects=%d elapsed=%dms',
    result.intents.length,
    result.terminalReason,
    result.diagnostics.searchComplete,
    result.diagnostics.nodesExpanded,
    result.diagnostics.applyCalls,
    result.diagnostics.rejectedCandidates,
    result.diagnostics.elapsedMs,
  );
  return result.intents;
}

function baselinePlan(state: GameState, seat: number): PlayerIntent[] {
  if (mode === 'stub') return [];
  return mctsDecide(state, seat, weights, {
    simulations: 30,
    mode: 'argmax',
    temperature: 0,
    turnPlan: { action: { candidates: 3, maxChainsPerOrigin: 2, maxLeaves: 30, maxApplies: 3000 } },
  }).plan.actionIntents;
}

function applyActionOnly(state: GameState, seat: number, intents: PlayerIntent[]): { state: GameState; actions: number; rejects: string[] } {
  let current = state;
  let actions = 0;
  const rejects: string[] = [];
  for (const intent of intents) {
    if (current.finished || current.currentSeat !== seat || current.phase !== 'ACTION') break;
    const result = applyIntent(current, { actor: { kind: 'PLAYER', seat }, intent });
    if (!result.ok) { rejects.push(result.reason); break; }
    current = result.state;
    if (intent.intentType === 'MOVE' || intent.intentType === 'ATTACK') actions++;
  }
  if (!current.finished && current.currentSeat === seat && current.phase === 'ACTION') {
    const result = applyIntent(current, { actor: { kind: 'PLAYER', seat }, intent: { intentType: 'SWITCH_PHASE' } });
    if (result.ok) current = result.state;
    else rejects.push(result.reason);
  }
  if (current.currentSeat === seat && current.phase === 'ADD_POINT' && !current.finished) {
    const result = applyIntent(current, { actor: { kind: 'PLAYER', seat }, intent: { intentType: 'SWITCH_PHASE' } });
    if (result.ok) current = result.state;
    else rejects.push(result.reason);
  }
  return { state: current, actions, rejects };
}

const map: MapFullData = pool.rotate(gameIndex);
const assignments = [{ seat: 1, playerId: 900001, isAI: false }, { seat: 2, playerId: 900002, isAI: false }];
let state = initState({ map, seatAssignments: assignments, seed: `diag-${gameIndex}`, timeSettings: { stepTime: 30, gameTime: 600, additionalTime: 10 } }).state;
const newSeat = gameIndex % 2 === 0 ? 1 : 2;
console.log('map=%s newSeat=%d mode=%s startPhase=%s seat=%d turn=%d', map.id, newSeat, mode, state.phase, state.currentSeat, state.turn);

for (let i = 0; i < maxIters && !state.finished; i++) {
  const seat = state.currentSeat;
  const beforePhase = state.phase;
  const beforeTurn = state.turn;
  const points = state.forces.find((force) => force.seat === seat)?.points ?? -1;
  if (state.phase === 'ADD_POINT') {
    const result = applyIntent(state, { actor: { kind: 'PLAYER', seat }, intent: { intentType: 'SWITCH_PHASE' } });
    console.log('#%d ADD_POINT seat=%d turn=%d points=%d -> ok=%s phase=%s seat=%d turn=%d', i, seat, beforeTurn, points,
      result.ok, result.ok ? result.state.phase : '-', result.ok ? result.state.currentSeat : -1, result.ok ? result.state.turn : -1);
    if (!result.ok) break;
    state = result.state;
    continue;
  }
  if (state.phase !== 'ACTION') {
    // 诊断：非 ACTION / 非 ADD_POINT 阶段直接打印并尝试推进（原脚本在这里 break）
    console.log('#%d UNEXPECTED phase=%s seat=%d turn=%d -> 原脚本在此 stalled', i, state.phase, seat, beforeTurn);
    const result = applyIntent(state, { actor: { kind: 'PLAYER', seat }, intent: { intentType: 'SWITCH_PHASE' } });
    if (!result.ok) break;
    state = result.state;
    continue;
  }
  const intents = seat === newSeat ? await newActionPlan(state) : baselinePlan(state, seat);
  const applied = applyActionOnly(state, seat, intents);
  console.log('#%d ACTION seat=%s(%d) turn=%d inputs=%d actionsApplied=%d rejects=%j -> phase=%s seat=%d turn=%d %s',
    i, seat === newSeat ? 'NEW' : 'BASE', seat, beforeTurn, intents.length, applied.actions, applied.rejects,
    applied.state.phase, applied.state.currentSeat, applied.state.turn,
    applied.state === state ? 'NO_CHANGE' : '');
  state = applied.state;
}
console.log('end phase=%s seat=%d turn=%d finished=%s', state.phase, state.currentSeat, state.turn, state.finished);
