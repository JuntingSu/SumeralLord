import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { applyIntent, initState } from '@dl/shared';
import type { GameState, MapFullData, PlayerIntent } from '@dl/shared';
import { MapPool } from '../../v1/lib/pool.js';
import { loadWeightRange } from '../../v1/lib/weights.js';
import { MAPS_DIR, WEIGHTS_DIR } from '../../v1/lib/paths.js';
import { mctsDecide } from '../../v1/lib/mcts.js';
import type { TeWeights } from '../../v1/lib/eval.js';
import { OnnxActionPolicy } from '../lib/onnx-policy.js';
import { planAction } from '../lib/search.js';
import { AllocationPotentialEvaluator } from '../lib/value.js';

interface SideStats {
  side: 'new' | 'baseline'; actionIntents: number; rejects: number;
  rejectReasons: Record<string, number>; actionBoundaries: number;
  explicitSwitches: number; autoSkips: number; finalStrength: number;
  finalLinked: number; finalStrongholds: number;
}

const games = Number(process.argv[2] ?? 32);
const maxTurns = Number(process.argv[3] ?? 20);
const output = process.argv[4] ?? 'action-planner/controlled-action-only.jsonl';
const modelFile = process.argv[5] ?? 'action-planner/action-pointer-v1.onnx';
const policyMode = (process.argv[6] ?? 'onnx') as 'onnx' | 'canonical';
const frontierValue = (process.argv[7] ?? 'features') as 'features' | 'continuation' | 'learned';
const completeAfterBudget = (process.argv[8] ?? '1') !== '0';
const applyBudget = Number(process.argv[9] ?? 3000);
const pool = new MapPool(MAPS_DIR);
const weights = loadWeightRange(WEIGHTS_DIR, 65, 65)[0].weights as TeWeights;
const policy = policyMode === 'canonical' ? null : await OnnxActionPolicy.load(modelFile);
const continuation = new AllocationPotentialEvaluator({ maxPlans: 32 });
mkdirSync(path.dirname(output), { recursive: true });

function emptySide(side: SideStats['side']): SideStats {
  return { side, actionIntents: 0, rejects: 0, rejectReasons: {}, actionBoundaries: 0,
    explicitSwitches: 0, autoSkips: 0, finalStrength: 0, finalLinked: 0, finalStrongholds: 0 };
}
function summarize(state: GameState, side: SideStats, seat: number): void {
  for (const tile of state.tiles) {
    const s = tile.soldier; if (!s || s.owner !== seat) continue;
    side.finalStrength += s.strength; if (s.isLinked) side.finalLinked++;
    if (tile.terrain === 1) side.finalStrongholds++;
  }
}
async function newActionPlan(state: GameState, seat: number): Promise<PlayerIntent[]> {
  const result = await planAction(state, { mode: 'beam', beamWidth: 4,
    policy: policy ? (observation) => policy.choose(observation) : undefined,
    continuation: frontierValue === 'continuation' ? continuation : undefined,
    valueBatch: frontierValue === 'learned' && policy ? (states, seat) => policy.values(states, seat) : undefined,
    frontierValue,
    completeAfterBudget,
    budget: { maxDepth: 100, maxNodes: 200, maxApplyCalls: applyBudget } });
  return result.intents;
}
function baselineActionPlan(state: GameState, seat: number): PlayerIntent[] {
  return mctsDecide(state, seat, weights, { simulations: 30, mode: 'argmax', temperature: 0,
    turnPlan: { action: { candidates: 3, maxChainsPerOrigin: 2, maxLeaves: 30, maxApplies: 3000 } } }).plan.actionIntents;
}
/** 两侧用同一个确定性加点评价器分配点数；否则点数只增不花，行动阶段从第 2 回合起全部自动跳过。 */
function allocateAddPoint(state: GameState, seat: number, side: SideStats): GameState {
  let current = state;
  if (current.finished || current.currentSeat !== seat || current.phase !== 'ADD_POINT') return current;
  const plan = continuation.evaluate(current, seat).representativePlan ?? [];
  for (const intent of plan) {
    if (current.finished || current.currentSeat !== seat || current.phase !== 'ADD_POINT') break;
    const result = applyIntent(current, { actor: { kind: 'PLAYER', seat }, intent });
    if (!result.ok) { side.rejects++; side.rejectReasons[result.reason] = (side.rejectReasons[result.reason] ?? 0) + 1; break; }
    current = result.state;
  }
  if (!current.finished && current.currentSeat === seat && current.phase === 'ADD_POINT') {
    const result = applyIntent(current, { actor: { kind: 'PLAYER', seat }, intent: { intentType: 'SWITCH_PHASE' } });
    if (result.ok) current = result.state;
    else { side.rejects++; side.rejectReasons[result.reason] = (side.rejectReasons[result.reason] ?? 0) + 1; }
  }
  return current;
}
function applyActionOnly(state: GameState, seat: number, intents: PlayerIntent[], side: SideStats): GameState {
  let current = state;
  for (const intent of intents) {
    if (current.finished || current.currentSeat !== seat || current.phase !== 'ACTION') break;
    const before = current;
    const result = applyIntent(current, { actor: { kind: 'PLAYER', seat }, intent });
    if (!result.ok) { side.rejects++; side.rejectReasons[result.reason] = (side.rejectReasons[result.reason] ?? 0) + 1; break; }
    current = result.state;
    if (intent.intentType === 'MOVE' || intent.intentType === 'ATTACK') side.actionIntents++;
    if (intent.intentType === 'SWITCH_PHASE') side.explicitSwitches++;
    if (before.phase === 'ACTION' && current.phase !== 'ACTION' && intent.intentType !== 'SWITCH_PHASE') side.autoSkips++;
  }
  if (!current.finished && current.currentSeat === seat && current.phase === 'ACTION') {
    const result = applyIntent(current, { actor: { kind: 'PLAYER', seat }, intent: { intentType: 'SWITCH_PHASE' } });
    if (result.ok) { current = result.state; side.explicitSwitches++; }
    else { side.rejects++; side.rejectReasons[result.reason] = (side.rejectReasons[result.reason] ?? 0) + 1; }
  }
  if (current.currentSeat === seat && current.phase === 'ADD_POINT' && !current.finished) {
    current = allocateAddPoint(current, seat, side);
  }
  side.actionBoundaries++; return current;
}
const lines: string[] = [];
for (let game = 0; game < games; game++) {
  const map: MapFullData = pool.rotate(game); const seed = `action-only-${game}`;
  const assignments = [{ seat: 1, playerId: 900001, isAI: false }, { seat: 2, playerId: 900002, isAI: false }];
  let state = initState({ map, seatAssignments: assignments, seed,
    timeSettings: { stepTime: 30, gameTime: 600, additionalTime: 10 } }).state;
  const newSeat = game % 2 === 0 ? 1 : 2;
  const sides: Record<number, SideStats> = { 1: emptySide(newSeat === 1 ? 'new' : 'baseline'), 2: emptySide(newSeat === 2 ? 'new' : 'baseline') };
  let turns = 0; let reason: 'max-turns' | 'finished' | 'stalled' = 'max-turns';
  while (!state.finished && turns < maxTurns) {
    const seat = state.currentSeat;
    if (state.phase === 'ADD_POINT') {
      const before = state;
      state = allocateAddPoint(state, seat, sides[seat]);
      if (state === before) { reason = 'stalled'; break; }
      turns++;
      continue;
    }
    if (state.phase !== 'ACTION') { reason = 'stalled'; break; }
    const beforeTurn = state.turn; const beforeSeat = state.currentSeat;
    state = applyActionOnly(state, seat, seat === newSeat ? await newActionPlan(state, seat) : baselineActionPlan(state, seat), sides[seat]);
    if (state.turn !== beforeTurn || state.currentSeat !== beforeSeat) turns++; else { reason = 'stalled'; break; }
  }
  if (state.finished) reason = 'finished';
  for (const seat of [1, 2]) summarize(state, sides[seat], seat);
  lines.push(JSON.stringify({ game, mapId: map.id, seed, newSeat, turns, reason,
    policyMode, frontierValue, completeAfterBudget, applyBudget,
    winnerTeam: state.winningTeam ?? -1, sides: [sides[1], sides[2]] }));
}
writeFileSync(output, `${lines.join('\n')}\n`);
process.stdout.write(JSON.stringify({ games, maxTurns, policyMode, frontierValue, completeAfterBudget, applyBudget, output }) + '\n');
