import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { initState, applyIntent } from '@dl/shared';
import type { GameState, MapFullData, PlayerIntent } from '@dl/shared';
import { planAction } from '../lib/search.js';
import { OnnxActionPolicy } from '../lib/onnx-policy.js';
import { AllocationPotentialEvaluator } from '../lib/value.js';
import { isActionTerminal } from '../lib/reducer.js';
import { MapPool } from '../../v1/lib/pool.js';
import { loadWeightRange } from '../../v1/lib/weights.js';
import { MAPS_DIR, WEIGHTS_DIR } from '../../v1/lib/paths.js';
import { mctsDecide } from '../../v1/lib/mcts.js';
import type { TeWeights } from '../../v1/lib/eval.js';

interface SideStats {
  side: 'new' | 'baseline';
  actionIntents: number;
  addPointIntents: number;
  rejects: number;
  rejectReasons: Record<string, number>;
  actionBoundaries: number;
  explicitSwitches: number;
  autoSkips: number;
  forceClears: number;
  victories: number;
  finalStrength: number;
  finalLinked: number;
  finalStrongholds: number;
}

interface GameSummary {
  game: number;
  mapId: string;
  seed: string;
  newSeat: number;
  winnerTeam: number;
  reason: string;
  sides: SideStats[];
}

const games = Number(process.argv[2] ?? 8);
const output = process.argv[3] ?? 'action-planner/controlled-compare.jsonl';
const modelFile = process.argv[4] ?? 'action-planner/action-pointer-v1.onnx';
const pool = new MapPool(MAPS_DIR);
const weights = loadWeightRange(WEIGHTS_DIR, 65, 65)[0].weights as TeWeights;
const policy = await OnnxActionPolicy.load(modelFile);
const continuation = new AllocationPotentialEvaluator({ maxPlans: 32 });
mkdirSync(path.dirname(output), { recursive: true });

function emptySide(side: SideStats['side']): SideStats {
  return { side, actionIntents: 0, addPointIntents: 0, rejects: 0, rejectReasons: {}, actionBoundaries: 0, explicitSwitches: 0, autoSkips: 0, forceClears: 0, victories: 0, finalStrength: 0, finalLinked: 0, finalStrongholds: 0 };
}

function summarize(state: GameState, side: SideStats, seat: number): void {
  for (const tile of state.tiles) {
    const soldier = tile.soldier;
    if (!soldier || soldier.owner !== seat) continue;
    side.finalStrength += soldier.strength;
    if (soldier.isLinked) side.finalLinked++;
    if (tile.terrain === 1) side.finalStrongholds++;
  }
}

function finishContinuation(state: GameState, seat: number, actionIntents: PlayerIntent[], continuationPlan: PlayerIntent[]): PlayerIntent[] {
  const out = [...actionIntents];
  let current = state;
  if (current.phase === 'ACTION' && !current.finished) {
    const result = applyIntent(current, { actor: { kind: 'PLAYER', seat }, intent: { intentType: 'SWITCH_PHASE' } });
    if (result.ok) {
      out.push({ intentType: 'SWITCH_PHASE' });
      current = result.state;
    }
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

async function baselinePlan(state: GameState, seat: number): Promise<PlayerIntent[]> {
  const decision = mctsDecide(state, seat, weights, {
    simulations: 30,
    mode: 'argmax',
    temperature: 0,
    turnPlan: { action: { candidates: 3, maxChainsPerOrigin: 2, maxLeaves: 30, maxApplies: 3000 } },
  });
  let actionState = state;
  for (const intent of decision.plan.actionIntents) {
    const result = applyIntent(actionState, { actor: { kind: 'PLAYER', seat }, intent });
    if (!result.ok) break;
    actionState = result.state;
    if (actionState.currentSeat !== seat || actionState.phase !== 'ACTION') break;
  }
  const continuationResult = continuation.evaluate(actionState, seat);
  return finishContinuation(state, seat, decision.plan.actionIntents, continuationResult.representativePlan ?? []);
}

async function newPlan(state: GameState, seat: number): Promise<PlayerIntent[]> {
  const action = await planAction(state, {
    mode: 'first-valid',
    policy: (observation) => policy.choose(observation),
    continuation,
    budget: { maxDepth: 200, maxApplyCalls: 250 },
  });
  const continuationResult = continuation.evaluate(action.terminalState, seat);
  return finishContinuation(state, seat, action.intents, continuationResult.representativePlan ?? []);
}

function applyPlan(state: GameState, seat: number, intents: PlayerIntent[], side: SideStats): GameState {
  let current = state;
  for (const intent of intents) {
    const before = current;
    const result = applyIntent(current, { actor: { kind: 'PLAYER', seat }, intent });
    if (!result.ok) {
      side.rejects++;
      side.rejectReasons[result.reason] = (side.rejectReasons[result.reason] ?? 0) + 1;
      break;
    }
    current = result.state;
    if (intent.intentType === 'ADD_POINT') side.addPointIntents++;
    else if (intent.intentType === 'MOVE' || intent.intentType === 'ATTACK') side.actionIntents++;
    if (intent.intentType === 'SWITCH_PHASE') side.explicitSwitches++;
    if (before.phase === 'ACTION' && current.phase !== 'ACTION' && intent.intentType !== 'SWITCH_PHASE') side.autoSkips++;
    if (current.finished) {
      side.victories++;
      if (result.chain.some((event) => event.kind === 'FORCE_CLEAR')) side.forceClears++;
    }
    if (current.currentSeat !== seat) {
      side.actionBoundaries++;
      break;
    }
  }
  return current;
}

const lines: string[] = [];
for (let game = 0; game < games; game++) {
  const map: MapFullData = pool.rotate(game);
  const seed = `controlled-${game}`;
  const assignments = [
    { seat: 1, playerId: 900001, isAI: false },
    { seat: 2, playerId: 900002, isAI: false },
  ];
  let state = initState({ map, seatAssignments: assignments, seed, timeSettings: { stepTime: 30, gameTime: 600, additionalTime: 10 } }).state;
  const newSeat = game % 2 === 0 ? 1 : 2;
  const sides: Record<number, SideStats> = { 1: emptySide(newSeat === 1 ? 'new' : 'baseline'), 2: emptySide(newSeat === 2 ? 'new' : 'baseline') };
  let reason = 'max-turns';
  let turns = 0;
  while (!state.finished && turns < 20) {
    const seat = state.currentSeat;
    const side = sides[seat];
    if (state.phase !== 'ACTION' && state.phase !== 'ADD_POINT') break;
    const intents = seat === newSeat && state.phase === 'ACTION' ? await newPlan(state, seat) : await baselinePlan(state, seat);
    const before = state;
    state = applyPlan(state, seat, intents, side);
    if (state.turn !== before.turn || state.currentSeat !== seat) turns++;
    if (state === before) break;
  }
  if (state.finished) reason = 'victory';
  for (const seat of [1, 2]) summarize(state, sides[seat], seat);
  const summary: GameSummary = {
    game,
    mapId: map.id,
    seed,
    newSeat,
    winnerTeam: state.winningTeam ?? -1,
    reason,
    sides: [sides[1], sides[2]],
  };
  lines.push(JSON.stringify(summary));
}
writeFileSync(output, `${lines.join('\n')}\n`);
process.stdout.write(JSON.stringify({ games, output }) + '\n');
