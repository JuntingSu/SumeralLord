// 临时诊断：复现 controlled-compare 的单局，逐回合打印两侧计划构成与局面强度。
// 用法: npx tsx action-planner/scripts/temp-diag-compare.ts <gameIndex> <maxTurns>
import { initState, applyIntent } from '@dl/shared';
import type { GameState, MapFullData, PlayerIntent } from '@dl/shared';
import { planAction } from '../lib/search.js';
import { OnnxActionPolicy } from '../lib/onnx-policy.js';
import { AllocationPotentialEvaluator, extractActionValueFeatures } from '../lib/value.js';
import { MapPool } from '../../v1/lib/pool.js';
import { loadWeightRange } from '../../v1/lib/weights.js';
import { MAPS_DIR, WEIGHTS_DIR } from '../../v1/lib/paths.js';
import { mctsDecide } from '../../v1/lib/mcts.js';
import type { TeWeights } from '../../v1/lib/eval.js';

const game = Number(process.argv[2] ?? 0);
const maxTurns = Number(process.argv[3] ?? 10);
const pool = new MapPool(MAPS_DIR);
const weights = loadWeightRange(WEIGHTS_DIR, 65, 65)[0].weights as TeWeights;
const policy = await OnnxActionPolicy.load('action-planner/action-pointer-v1.onnx');
const continuation = new AllocationPotentialEvaluator({ maxPlans: 32 });

function forward(state: GameState, seat: number, intents: PlayerIntent[]): { state: GameState; applied: number; rejects: string[] } {
  let current = state;
  let applied = 0;
  const rejects: string[] = [];
  for (const intent of intents) {
    const result = applyIntent(current, { actor: { kind: 'PLAYER', seat }, intent });
    if (!result.ok) { rejects.push(`${intent.intentType}:${result.reason}`); break; }
    current = result.state;
    applied++;
    if (current.currentSeat !== seat || current.finished) break;
  }
  return { state: current, applied, rejects };
}

function finishContinuation(state: GameState, seat: number, actionIntents: PlayerIntent[], continuationPlan: PlayerIntent[]): PlayerIntent[] {
  const out = [...actionIntents];
  let current = state;
  if (current.phase === 'ACTION' && !current.finished) {
    const result = applyIntent(current, { actor: { kind: 'PLAYER', seat }, intent: { intentType: 'SWITCH_PHASE' } });
    if (result.ok) { out.push({ intentType: 'SWITCH_PHASE' }); current = result.state; }
  }
  for (const intent of continuationPlan) {
    if (current.finished || current.currentSeat !== seat || current.phase !== 'ADD_POINT') break;
    const result = applyIntent(current, { actor: { kind: 'PLAYER', seat }, intent });
    if (!result.ok) break;
    out.push(intent);
    current = result.state;
  }
  if (!current.finished && current.currentSeat === seat && current.phase === 'ADD_POINT') out.push({ intentType: 'SWITCH_PHASE' });
  return out;
}

async function newPlan(state: GameState, seat: number): Promise<PlayerIntent[]> {
  const action = await planAction(state, {
    mode: 'first-valid',
    policy: (observation) => policy.choose(observation),
    continuation,
    budget: { maxDepth: 200, maxApplyCalls: 250 },
  });
  const cont = continuation.evaluate(action.terminalState, seat);
  console.log('     new planAction: intents=%d reason=%s complete=%s applies=%d maxDepth=%d rejects=%d elapsed=%dms terminalPhase=%s',
    action.intents.length, action.terminalReason, action.diagnostics.searchComplete, action.diagnostics.applyCalls,
    action.diagnostics.maxDepth, action.diagnostics.rejectedCandidates, action.diagnostics.elapsedMs, action.terminalState.phase);
  console.log('     continuation: value=%s source=%s complete=%s plan=%j', cont.scalarValue.toFixed(1), cont.source, cont.complete, cont.representativePlan);
  return finishContinuation(state, seat, action.intents, cont.representativePlan ?? []);
}

async function baselinePlan(state: GameState, seat: number): Promise<PlayerIntent[]> {
  const decision = mctsDecide(state, seat, weights, {
    simulations: 30, mode: 'argmax', temperature: 0,
    turnPlan: { action: { candidates: 3, maxChainsPerOrigin: 2, maxLeaves: 30, maxApplies: 3000 } },
  });
  let actionState = state;
  for (const intent of decision.plan.actionIntents) {
    const result = applyIntent(actionState, { actor: { kind: 'PLAYER', seat }, intent });
    if (!result.ok) break;
    actionState = result.state;
    if (actionState.currentSeat !== seat || actionState.phase !== 'ACTION') break;
  }
  const cont = continuation.evaluate(actionState, seat);
  console.log('     basel planAction: intents=%d continuationPlan=%j', decision.plan.actionIntents.length, cont.representativePlan);
  return finishContinuation(state, seat, decision.plan.actionIntents, cont.representativePlan ?? []);
}

function board(state: GameState, seat: number): string {
  let strength = 0; let linked = 0; let soldiers = 0;
  for (const tile of state.tiles) {
    const s = tile.soldier;
    if (!s || s.owner !== seat) continue;
    soldiers++; strength += s.strength; if (s.isLinked) linked++;
  }
  const points = state.forces.find((f) => f.seat === seat)?.points ?? -1;
  return `soldiers=${soldiers} strength=${strength} linked=${linked} points=${points}`;
}

const map: MapFullData = pool.rotate(game);
const assignments = [{ seat: 1, playerId: 900001, isAI: false }, { seat: 2, playerId: 900002, isAI: false }];
let state = initState({ map, seatAssignments: assignments, seed: `compare-diag-${game}`, timeSettings: { stepTime: 30, gameTime: 600, additionalTime: 10 } }).state;
const newSeat = game % 2 === 0 ? 1 : 2;
console.log('map=%s newSeat=%d start: %s | %s', map.id, newSeat, board(state, 1), board(state, 2));

let turns = 0;
let iteration = 0;
while (!state.finished && turns < maxTurns && iteration < 200) {
  iteration++;
  const seat = state.currentSeat;
  if (state.phase !== 'ACTION' && state.phase !== 'ADD_POINT') { console.log('break: phase=%s seat=%d', state.phase, seat); break; }
  const before = state;
  const isNew = seat === newSeat && state.phase === 'ACTION';
  console.log('-- iter=%d turn=%d seat=%s(%d) phase=%s | p1:%s | p2:%s', iteration, state.turn, isNew ? 'NEW' : 'BASE', seat, state.phase, board(state, 1), board(state, 2));
  const intents = isNew ? await newPlan(state, seat) : await baselinePlan(state, seat);
  const fwd = forward(state, seat, intents);
  console.log('     forward: intents=%d applied=%d rejects=%j -> phase=%s seat=%d turn=%d', intents.length, fwd.applied, fwd.rejects, fwd.state.phase, fwd.state.currentSeat, fwd.state.turn);
  state = fwd.state;
  if (state.turn !== before.turn || state.currentSeat !== seat) turns++;
  if (state === before) { console.log('break: no state change'); break; }
}
console.log('end finished=%s winner=%s turn=%d | p1:%s | p2:%s', state.finished, state.winningTeam, state.turn, board(state, 1), board(state, 2));
