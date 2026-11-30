// 整局对照：新侧（action planner + 加点策略） vs v45 MCTS（完整回合：行动 + 加点）。
// 用法: tsx action-planner/scripts/controlled-v45.ts <games> <maxTurns> <out.jsonl> <actionModel> <addMode> [v45Sims] [pairModel]
// addMode: pair | fill | heuristic | teacher
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { applyIntent, initState } from '@dl/shared';
import type { GameState, MapFullData, PlayerIntent } from '@dl/shared';
import { MapPool } from '../../v1/lib/pool.js';
import { MAPS_DIR, WEIGHTS_DIR } from '../../v1/lib/paths.js';
import { loadWeightRange } from '../../v1/lib/weights.js';
import { mctsDecide } from '../../v1/lib/mcts.js';
import type { TeWeights } from '../../v1/lib/eval.js';
import { planAction } from '../lib/search.js';
import { OnnxActionPolicy } from '../lib/onnx-policy.js';
import { OnnxAddPointPairPolicy } from '../lib/addpoint-pair-onnx.js';
import { OnnxAddPointEnsemblePolicy } from '../lib/addpoint-ensemble.js';
import { HeuristicAddPointEvaluator, heuristicAllocation } from '../lib/addpoint-heuristic.js';
import { applyAllocationIntents, defenseOnlyAllocation } from '../lib/addpoint-pair.js';
import { allocationToIntents } from '../lib/addpoint.js';
import { exposedFill, searchAddPointTeacher } from '../lib/addpoint-teacher.js';
import { addPointOpponentRolloutValue } from '../lib/addpoint-opponent-rollout.js';

const games = Number(process.argv[2] ?? 10);
const maxTurns = Number(process.argv[3] ?? 60);
const output = process.argv[4] ?? 'action-planner/controlled-v45.jsonl';
const actionModel = process.argv[5] ?? 'action-planner/action-pointer-v2.onnx';
const addMode = (process.argv[6] ?? 'pair') as 'pair' | 'fill' | 'heuristic' | 'teacher' | 'ensemble';
const v45Sims = Number(process.argv[7] ?? 30);
const pairModel = process.argv[8] ?? 'temp/addpoint/addpoint-pair.onnx';
const applyBudget = Number(process.argv[9] ?? 6000);
const beamWidth = Number(process.argv[10] ?? 6);
const maxNodes = Number(process.argv[11] ?? 800);
const mapsDir = process.argv[12] ?? MAPS_DIR;
const secondaryModel = process.argv[13] ?? 'temp/addpoint/addpoint-pair-v3rel-fresh.onnx';
const valueModel = process.argv[14] ?? 'action-planner/runs/addpoint/value-after.onnx';
const v45Temperature = Number(process.argv[15] ?? '1.0');

const pool = new MapPool(mapsDir);
const weights45 = loadWeightRange(WEIGHTS_DIR, 45, 45)[0].weights as TeWeights;
const actionPolicy = await OnnxActionPolicy.load(actionModel);
const pairPolicy = addMode === 'pair' ? await OnnxAddPointPairPolicy.load(pairModel) : null;
const ensemblePolicy = addMode === 'ensemble'
  ? await OnnxAddPointEnsemblePolicy.load(pairModel, secondaryModel, valueModel)
  : null;
const heuristic = new HeuristicAddPointEvaluator();
mkdirSync(path.dirname(output), { recursive: true });

interface SideStats {
  side: 'new' | 'v45';
  addPointPhases: number;
  pointsSpent: number;
  addPointTargets: number;
  actionIntents: number;
  rejects: number;
  rejectReasons: Record<string, number>;
}

function emptySide(side: SideStats['side']): SideStats {
  return { side, addPointPhases: 0, pointsSpent: 0, addPointTargets: 0, actionIntents: 0, rejects: 0, rejectReasons: {} };
}

function applyIntents(state: GameState, seat: number, intents: PlayerIntent[], stats: SideStats): GameState {
  let current = state;
  for (const intent of intents) {
    if (current.finished || current.currentSeat !== seat) break;
    const result = applyIntent(current, { actor: { kind: 'PLAYER', seat }, intent });
    if (!result.ok) {
      stats.rejects++;
      stats.rejectReasons[result.reason] = (stats.rejectReasons[result.reason] ?? 0) + 1;
      continue;
    }
    current = result.state;
    if (intent.intentType === 'MOVE' || intent.intentType === 'ATTACK') stats.actionIntents++;
    if (intent.intentType === 'ADD_POINT') {
      stats.pointsSpent += intent.amount;
      stats.addPointTargets++;
    }
  }
  return current;
}

async function newActionPlan(state: GameState, seat: number): Promise<PlayerIntent[]> {
  const result = await planAction(state, {
    mode: 'beam',
    beamWidth,
    policy: (observation) => actionPolicy.choose(observation),
    budget: { maxDepth: 100, maxNodes, maxApplyCalls: applyBudget },
    completeAfterBudget: true,
  });
  return result.intents;
}

async function newAddPoint(state: GameState, seat: number): Promise<PlayerIntent[]> {
  if (addMode === 'ensemble' && ensemblePolicy) {
    const plan = await ensemblePolicy.planWithFill(state, seat);
    return [...plan.intents];
  }
  if (addMode === 'pair' && pairPolicy) {
    const plan = await pairPolicy.planWithFill(state, seat);
    return [...plan.intents];
  }
  if (addMode === 'heuristic') {
    return [...allocationToIntents(heuristicAllocation(state, seat), state.forces.find((force) => force.seat === seat)?.points ?? 0)];
  }
  if (addMode === 'fill') {
    const points = state.forces.find((force) => force.seat === seat)?.points ?? 0;
    const defense = defenseOnlyAllocation(state, seat);
    const combined = new Map<number, number>(defense);
    let current = applyAllocationIntents(state, seat, defense);
    if (!current.finished && current.currentSeat === seat && current.phase === 'ADD_POINT') {
      const fill = exposedFill(current, seat);
      for (const [tile, amount] of fill) combined.set(tile, (combined.get(tile) ?? 0) + amount);
      current = applyAllocationIntents(current, seat, fill);
    }
    return [...allocationToIntents(combined, points)];
  }
  if (addMode === 'teacher') {
    const teacher = await searchAddPointTeacher(state, seat, {
      planValue: async (valueState, valueSeat, allocation) =>
        (await addPointOpponentRolloutValue(valueState, valueSeat, allocation, {
          planOpponent: async (opponentState, opponentSeat) => {
            const plan = await planAction(opponentState, {
              mode: 'beam', beamWidth: 2,
              policy: (observation) => actionPolicy.choose(observation),
              budget: { maxDepth: 100, maxNodes: 60, maxApplyCalls: 300 },
              completeAfterBudget: true,
            });
            return [...plan.intents];
          },
          planOurAction: (ourState, ourSeat) => newActionPlan(ourState, ourSeat),
        })).value,
      maxTargetsPerSoldier: 8,
      targetMode: 'all',
      maxPlans: 8,
      includeAnchor: false,
      exposedFill: true,
    });
    return [...teacher.best.intents];
  }
  return heuristic.evaluate(state, seat).representativePlan ?? [];
}

function hashSeed(text: string): number {
  let hash = 2166136261 >>> 0;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash || 1;
}

function seededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
}

function v45Turn(state: GameState, seat: number): PlayerIntent[] {
  const rng = seededRng(hashSeed(`${state.seed}|${state.turn}|${seat}`));
  const decision = mctsDecide(state, seat, weights45, {
    simulations: v45Sims,
    mode: 'sample',
    temperature: v45Temperature,
    rng,
    turnPlan: { action: { candidates: 3, maxChainsPerOrigin: 2, maxLeaves: 30, maxApplies: 3000 } },
  });
  return [...decision.plan.actionIntents, ...decision.plan.addPointIntents];
}

const rows: string[] = [];
const summary = { newWins: 0, v45Wins: 0, unfinished: 0, games: 0 };
for (let game = 0; game < games; game++) {
  const map: MapFullData = pool.rotate(game);
  const seed = `v45-match-${game}`;
  let state = initState({
    map,
    seatAssignments: [
      { seat: 1, playerId: 900001, isAI: false },
      { seat: 2, playerId: 900002, isAI: false },
    ],
    seed,
    timeSettings: { stepTime: 30, gameTime: 600, additionalTime: 10 },
  }).state;
  const newSeat = game % 2 === 0 ? 1 : 2;
  const sides: Record<number, SideStats> = {
    1: emptySide(newSeat === 1 ? 'new' : 'v45'),
    2: emptySide(newSeat === 2 ? 'new' : 'v45'),
  };
  let turns = 0;
  let iterations = 0;
  let reason: 'max-turns' | 'finished' | 'stalled' = 'max-turns';
  while (!state.finished && turns < maxTurns && iterations < maxTurns * 8) {
    iterations++;
    const seat = state.currentSeat;
    const stats = sides[seat];
    const before = state;
    if (seat === newSeat) {
      if (state.phase === 'ADD_POINT') {
        stats.addPointPhases++;
        state = applyIntents(state, seat, await newAddPoint(state, seat), stats);
      } else if (state.phase === 'ACTION') {
        state = applyIntents(state, seat, await newActionPlan(state, seat), stats);
      } else {
        reason = 'stalled';
        break;
      }
    } else {
      if (state.phase === 'ADD_POINT') stats.addPointPhases++;
      let intents = v45Turn(state, seat);
      if (intents.length === 0) {
        intents = state.phase === 'ADD_POINT'
          ? allocationToIntents(heuristicAllocation(state, seat), state.forces.find((force) => force.seat === seat)?.points ?? 0)
          : [{ intentType: 'SWITCH_PHASE' }];
      }
      state = applyIntents(state, seat, intents, stats);
    }
    if (state === before) {
      reason = 'stalled';
      break;
    }
    if (state.turn !== before.turn || state.currentSeat !== before.currentSeat) turns++;
  }
  if (state.finished) reason = 'finished';
  const newTeam = state.forces.find((force) => force.seat === newSeat)?.team ?? -1;
  let result: 'new' | 'v45' | 'unfinished';
  if (!state.finished || state.winningTeam === null || state.winningTeam < 0) {
    result = state.finished ? 'unfinished' : 'unfinished';
  } else {
    result = state.winningTeam === newTeam ? 'new' : 'v45';
  }
  summary.games++;
  if (result === 'new') summary.newWins++;
  else if (result === 'v45') summary.v45Wins++;
  else summary.unfinished++;
  rows.push(JSON.stringify({
    game, mapId: map.id, seed, newSeat, turns, reason, result,
    winningTeam: state.winningTeam,
    sides: [sides[1], sides[2]],
  }));
}
writeFileSync(output, rows.length > 0 ? `${rows.join('\n')}\n` : '');
console.log(JSON.stringify({ games, maxTurns, addMode, actionModel, v45Sims, v45Temperature, pairModel, applyBudget, beamWidth, maxNodes, mapsDir, output, summary }));
