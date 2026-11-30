// 临时 A/B 擂台：两侧都用 beam+同一策略模型+同一加点器，只让 frontierValue 不同，
// 直接对打，消除"各自打 MCTS"的方差。
// 用法: npx tsx action-planner/scripts/temp-arena-ab.ts <games> <turns> <model.onnx> <armA> <armB> <applyBudget> <out.jsonl>
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { initState, applyIntent } from '@dl/shared';
import type { GameState, MapFullData, PlayerIntent } from '@dl/shared';
import { MapPool } from '../../v1/lib/pool.js';
import { MAPS_DIR } from '../../v1/lib/paths.js';
import { OnnxActionPolicy } from '../lib/onnx-policy.js';
import { planAction } from '../lib/search.js';
import { AllocationPotentialEvaluator } from '../lib/value.js';

type Arm = 'features' | 'continuation' | 'learned' | 'learned-terminal' | 'longest';

const games = Number(process.argv[2] ?? 12);
const maxTurns = Number(process.argv[3] ?? 24);
const modelFile = process.argv[4] ?? 'action-planner/action-pointer-v1.onnx';
const armA = (process.argv[5] ?? 'features') as Arm;
const armB = (process.argv[6] ?? 'learned') as Arm;
const applyBudget = Number(process.argv[7] ?? 3000);
const output = process.argv[8] ?? '../temp/action-planner-diag/arena-ab.jsonl';
const debug = process.env.ARENA_DEBUG === '1';

const pool = new MapPool(MAPS_DIR);
const policy = await OnnxActionPolicy.load(modelFile);
const continuation = new AllocationPotentialEvaluator({ maxPlans: 32 });
mkdirSync(path.dirname(output), { recursive: true });

interface SideStats { arm: Arm; actionIntents: number; rejects: number; boundaries: number; finalStrength: number; finalLinked: number; finalStrongholds: number }
const empty = (arm: Arm): SideStats => ({ arm, actionIntents: 0, rejects: 0, boundaries: 0, finalStrength: 0, finalLinked: 0, finalStrongholds: 0 });

async function plan(state: GameState, seat: number, arm: Arm): Promise<PlayerIntent[]> {
  const result = await planAction(state, {
    mode: 'beam',
    beamWidth: 4,
    policy: (observation) => policy.choose(observation),
    continuation: undefined,
    valueBatch: arm === 'learned' || arm === 'learned-terminal'
      ? (states, valueSeat) => policy.values(states, valueSeat)
      : undefined,
    frontierValue: arm === 'learned-terminal' || arm === 'longest' ? 'features' : arm,
    terminalSelection: arm === 'learned-terminal' ? 'learned' : arm === 'longest' ? 'longest' : 'heuristic',
    completeAfterBudget: true,
    budget: { maxDepth: 100, maxNodes: 200, maxApplyCalls: applyBudget },
  });
  const cont = continuation.evaluate(result.terminalState, seat);
  const out: PlayerIntent[] = [...result.intents];
  let current = result.terminalState;
  if (current.phase === 'ACTION' && !current.finished && current.currentSeat === seat) {
    const switched = applyIntent(current, { actor: { kind: 'PLAYER', seat }, intent: { intentType: 'SWITCH_PHASE' } });
    if (switched.ok) { out.push({ intentType: 'SWITCH_PHASE' }); current = switched.state; }
  }
  for (const intent of cont.representativePlan ?? []) {
    if (current.finished || current.currentSeat !== seat || current.phase !== 'ADD_POINT') break;
    const applied = applyIntent(current, { actor: { kind: 'PLAYER', seat }, intent });
    if (!applied.ok) break;
    out.push(intent);
    current = applied.state;
  }
  if (!current.finished && current.currentSeat === seat && current.phase === 'ADD_POINT') out.push({ intentType: 'SWITCH_PHASE' });
  return out;
}

function applyPlan(state: GameState, seat: number, intents: PlayerIntent[], side: SideStats): GameState {
  let current = state;
  for (const intent of intents) {
    if (current.finished || current.currentSeat !== seat || current.phase !== 'ACTION') break;
    const applied = applyIntent(current, { actor: { kind: 'PLAYER', seat }, intent });
    if (!applied.ok) { side.rejects++; break; }
    current = applied.state;
    if (intent.intentType === 'MOVE' || intent.intentType === 'ATTACK') side.actionIntents++;
    if (current.currentSeat !== seat) { side.boundaries++; break; }
  }
  if (!current.finished && current.currentSeat === seat && current.phase === 'ADD_POINT') {
    const cont = continuation.evaluate(current, seat);
    for (const intent of cont.representativePlan ?? []) {
      if (current.finished || current.currentSeat !== seat || current.phase !== 'ADD_POINT') break;
      const applied = applyIntent(current, { actor: { kind: 'PLAYER', seat }, intent });
      if (!applied.ok) break;
      current = applied.state;
    }
    if (!current.finished && current.currentSeat === seat && current.phase === 'ADD_POINT') {
      const switched = applyIntent(current, { actor: { kind: 'PLAYER', seat }, intent: { intentType: 'SWITCH_PHASE' } });
      if (switched.ok) current = switched.state;
      else side.rejects++;
    }
  }
  if (!current.finished && current.currentSeat === seat && current.phase === 'ACTION') {
    const switched = applyIntent(current, { actor: { kind: 'PLAYER', seat }, intent: { intentType: 'SWITCH_PHASE' } });
    if (switched.ok) current = switched.state;
  }
  return current;
}

function allocateAddPoint(state: GameState, seat: number, side: SideStats): GameState {
  let current = state;
  if (current.finished || current.currentSeat !== seat || current.phase !== 'ADD_POINT') return current;
  const cont = continuation.evaluate(current, seat);
  for (const intent of cont.representativePlan ?? []) {
    if (current.finished || current.currentSeat !== seat || current.phase !== 'ADD_POINT') break;
    const applied = applyIntent(current, { actor: { kind: 'PLAYER', seat }, intent });
    if (!applied.ok) { side.rejects++; break; }
    current = applied.state;
  }
  if (!current.finished && current.currentSeat === seat && current.phase === 'ADD_POINT') {
    const switched = applyIntent(current, { actor: { kind: 'PLAYER', seat }, intent: { intentType: 'SWITCH_PHASE' } });
    if (switched.ok) current = switched.state;
    else side.rejects++;
  }
  return current;
}

function summarize(state: GameState, seat: number, side: SideStats): void {
  for (const tile of state.tiles) {
    const soldier = tile.soldier;
    if (!soldier || soldier.owner !== seat) continue;
    side.finalStrength += soldier.strength;
    if (soldier.isLinked) side.finalLinked++;
    if (tile.terrain === 1) side.finalStrongholds++;
  }
}

const rows: string[] = [];
for (let game = 0; game < games; game++) {
  const map: MapFullData = pool.rotate(game);
  const seed = `arena-ab-${game}`;
  const assignments = [{ seat: 1, playerId: 900001, isAI: false }, { seat: 2, playerId: 900002, isAI: false }];
  let state = initState({ map, seatAssignments: assignments, seed, timeSettings: { stepTime: 30, gameTime: 600, additionalTime: 10 } }).state;
  const armBySeat: Record<number, Arm> = game % 2 === 0 ? { 1: armA, 2: armB } : { 1: armB, 2: armA };
  const sides: Record<number, SideStats> = { 1: empty(armBySeat[1]), 2: empty(armBySeat[2]) };
  let turns = 0;
  let iterations = 0;
  let reason: 'max-turns' | 'finished' | 'stalled' = 'max-turns';
  while (!state.finished && turns < maxTurns && iterations < 4000) {
    iterations++;
    const seat = state.currentSeat;
    if (state.phase === 'ADD_POINT') {
      const before = state;
      const beforeTurn = state.turn;
      state = allocateAddPoint(state, seat, sides[seat]);
      if (state === before) { reason = 'stalled'; break; }
      if (state.turn !== beforeTurn) turns++;
      continue;
    }
    if (state.phase !== 'ACTION') { reason = 'stalled'; break; }
    const beforeTurn = state.turn;
    const beforeSeat = state.currentSeat;
    const pointsBefore = state.forces.find((force) => force.seat === seat)?.points ?? -1;
    const actionsBefore = sides[seat].actionIntents;
    const intents = await plan(state, seat, armBySeat[seat]);
    state = applyPlan(state, seat, intents, sides[seat]);
    if (debug) {
      console.log('  t%d seat%d arm=%s pts%d intents=%d actions+%d -> phase=%s seat=%d turn=%d',
        beforeTurn, beforeSeat, armBySeat[beforeSeat], pointsBefore, intents.length,
        sides[beforeSeat].actionIntents - actionsBefore, state.phase, state.currentSeat, state.turn);
    }
    if (state.turn !== beforeTurn) turns++;
    if (state.turn === beforeTurn && state.currentSeat === beforeSeat) { reason = 'stalled'; break; }
  }
  if (state.finished) reason = 'finished';
  for (const seat of [1, 2]) summarize(state, seat, sides[seat]);
  const winnerArm = state.finished && state.winningTeam !== null && state.winningTeam >= 0
    ? (state.forces.find((force) => force.team === state.winningTeam)?.seat === 1 ? sides[1].arm : sides[2].arm)
    : null;
  rows.push(JSON.stringify({
    game, mapId: map.id, seed, turns, reason, winnerArm,
    winnerTeam: state.winningTeam ?? -1,
    seatArms: armBySeat,
    sides: [sides[1], sides[2]],
  }));
}
writeFileSync(output, `${rows.join('\n')}\n`);

const tally: Record<string, { wins: number; losses: number; draws: number; strength: number; actions: number; rejects: number }> = {};
for (const line of rows) {
  const row = JSON.parse(line) as { winnerArm: string | null; sides: Array<{ arm: Arm; finalStrength: number; actionIntents: number; rejects: number }> };
  for (const side of row.sides) {
    const entry = tally[side.arm] ?? (tally[side.arm] = { wins: 0, losses: 0, draws: 0, strength: 0, actions: 0, rejects: 0 });
    entry.strength += side.finalStrength;
    entry.actions += side.actionIntents;
    entry.rejects += side.rejects;
  }
  const a = row.sides.find((side) => side.arm === armA);
  const b = row.sides.find((side) => side.arm === armB);
  if (a && b) {
    const ea = tally[armA];
    const eb = tally[armB];
    if (row.winnerArm === armA) { ea.wins++; eb.losses++; }
    else if (row.winnerArm === armB) { eb.wins++; ea.losses++; }
    else { ea.draws++; eb.draws++; }
  }
}
for (const arm of Object.keys(tally)) {
  const entry = tally[arm];
  const n = entry.wins + entry.losses + entry.draws;
  console.log(JSON.stringify({
    arm, games: n, wins: entry.wins, losses: entry.losses, draws: entry.draws,
    avgStrength: entry.strength / Math.max(1, n),
    avgActions: entry.actions / Math.max(1, n),
    rejects: entry.rejects,
  }));
}
process.stdout.write(JSON.stringify({ games, maxTurns, modelFile, armA, armB, applyBudget, output }) + '\n');
