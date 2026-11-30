// 控制实验：两侧相同的 ACTION planner / 相同的 action 预算，只让 ADD_POINT 策略不同。
// 用法: tsx action-planner/scripts/controlled-addpoint-only.ts <games> <maxTurns> <out.jsonl> <model.onnx> [first-valid|beam]
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { applyIntent, initState } from '@dl/shared';
import type { GameState, MapFullData, PlayerIntent } from '@dl/shared';
import { MapPool } from '../../v1/lib/pool.js';
import { MAPS_DIR } from '../../v1/lib/paths.js';
import { planAction } from '../lib/search.js';
import { HeuristicAddPointEvaluator } from '../lib/addpoint-heuristic.js';
import { OnnxAddPointPolicy } from '../lib/addpoint-onnx.js';
import { OnnxActionPolicy } from '../lib/onnx-policy.js';
import { exposedFill, searchAddPointTeacher } from '../lib/addpoint-teacher.js';
import { applyAllocationIntents, defenseOnlyAllocation } from '../lib/addpoint-pair.js';
import { OnnxAddPointPairPolicy } from '../lib/addpoint-pair-onnx.js';
import { ILPPOValue } from '../lib/ilppo-value.js';
import { addPointPlanShaping } from '../lib/addpoint-shaping.js';
import { addPointOpponentRolloutValue } from '../lib/addpoint-opponent-rollout.js';
import { allocationToIntents, buildAddPointContext } from '../lib/addpoint.js';

const games = Number(process.argv[2] ?? 20);
const maxTurns = Number(process.argv[3] ?? 30);
const output = process.argv[4] ?? 'action-planner/controlled-addpoint-only.jsonl';
const modelFile = process.argv[5] ?? 'temp/addpoint/addpoint-bc.onnx';
const mode = (process.argv[6] ?? 'first-valid') as 'first-valid' | 'beam';
const baselineMode = (process.argv[7] ?? 'heuristic') as 'heuristic' | 'all_one' | 'onnx' | 'teacher' | 'pair';
const newMode = (process.argv[8] ?? 'onnx') as 'onnx' | 'onnx-save' | 'onnx-t06' | 'heuristic' | 'hybrid' | 'teacher' | 'fill' | 'pair';
const actionModelFile = process.argv[9] ?? '';
const actionPolicy = actionModelFile ? await OnnxActionPolicy.load(actionModelFile) : null;
const teacherValueMode = (process.argv[10] ?? 'action') as 'action' | 'ilppo' | 'shaping' | 'opponent';
const teacherExposedFill = (process.argv[11] ?? '0') === '1';
const pairModelFile = process.argv[12] ?? 'temp/addpoint/addpoint-pair.onnx';
const pairPolicy = (newMode === 'pair' || baselineMode === 'pair')
  ? await OnnxAddPointPairPolicy.load(pairModelFile)
  : null;
const ilppoValue = teacherValueMode === 'ilppo' ? await ILPPOValue.load('il-ppo/runs/weights/il-model.onnx') : null;

const pool = new MapPool(MAPS_DIR);
const heuristic = new HeuristicAddPointEvaluator();
const newPolicy = await OnnxAddPointPolicy.load(modelFile);
mkdirSync(path.dirname(output), { recursive: true });

interface SideStats {
  side: 'new' | 'baseline';
  addPointPhases: number;
  addPointIntents: number;
  addPointTargets: number;
  pointsSpent: number;
  actionIntents: number;
  rejects: number;
  rejectReasons: Record<string, number>;
}

function emptySide(side: SideStats['side']): SideStats {
  return {
    side,
    addPointPhases: 0,
    addPointIntents: 0,
    addPointTargets: 0,
    pointsSpent: 0,
    actionIntents: 0,
    rejects: 0,
    rejectReasons: {},
  };
}

function applyIntents(state: GameState, seat: number, intents: PlayerIntent[], stats: SideStats): GameState {
  let current = state;
  for (const intent of intents) {
    if (current.finished) break;
    if (current.currentSeat !== seat) break;
    const before = current;
    const result = applyIntent(current, { actor: { kind: 'PLAYER', seat }, intent });
    if (!result.ok) {
      stats.rejects++;
      stats.rejectReasons[result.reason] = (stats.rejectReasons[result.reason] ?? 0) + 1;
      break;
    }
    current = result.state;
    if (intent.intentType === 'MOVE' || intent.intentType === 'ATTACK') stats.actionIntents++;
    if (intent.intentType === 'ADD_POINT') {
      stats.addPointIntents++;
      stats.pointsSpent += intent.amount;
      stats.addPointTargets++;
    }
    if (before.phase === 'ACTION' && current.phase !== 'ACTION' && intent.intentType !== 'SWITCH_PHASE') {
      // 行动阶段自动结束（无兵可动/据点清除），不计额外 SWITCH
    }
  }
  return current;
}

async function teacherPlan(state: GameState, seat: number): Promise<PlayerIntent[]> {
  if (!actionPolicy) return heuristic.evaluate(state, seat).representativePlan ?? [];
  const planValue = teacherValueMode === 'shaping'
    ? (valueState: GameState, valueSeat: number, allocation: Map<number, number>) =>
      addPointPlanShaping(valueState, valueSeat, allocation)
    : teacherValueMode === 'opponent'
      ? async (valueState: GameState, valueSeat: number, allocation: Map<number, number>) =>
        (await addPointOpponentRolloutValue(valueState, valueSeat, allocation, {
          planOurAction: async (ourState, ourSeat) => actionPlan(ourState, ourSeat),
          planOpponent: async (opponentState, opponentSeat) => {
            const plan = await planAction(opponentState, {
              mode: 'beam',
              beamWidth: 2,
              policy: actionPolicy ? (observation) => actionPolicy.choose(observation) : undefined,
              budget: { maxDepth: 100, maxNodes: 60, maxApplyCalls: 300 },
              completeAfterBudget: true,
            });
            const intents: PlayerIntent[] = [...plan.intents];
            if (!plan.terminalState.finished && plan.terminalState.currentSeat === opponentSeat && plan.terminalState.phase === 'ACTION') {
              intents.push({ intentType: 'SWITCH_PHASE' });
            }
            return intents;
          },
        })).value
      : undefined;
  const result = await searchAddPointTeacher(state, seat, {
    planValue,
    actionValue: planValue
      ? undefined
      : (states, valueSeat) => ilppoValue ? ilppoValue.values(states, valueSeat) : actionPolicy.values(states, valueSeat),
    maxTargetsPerSoldier: 8,
    targetMode: 'all',
    maxPlans: teacherValueMode === 'opponent' ? 8 : undefined,
    anchorMargin: teacherValueMode === 'opponent' ? 1.0 : 0,
    includeAnchor: teacherValueMode === 'opponent' ? false : true,
    exposedFill: teacherExposedFill,
  });
  return result.best.intents;
}

async function actionPlan(state: GameState, seat: number): Promise<PlayerIntent[]> {
  const useBeam = mode === 'beam' || actionPolicy !== null;
  const result = await planAction(state, {
    mode: useBeam ? 'beam' : 'first-valid',
    policy: actionPolicy ? (observation) => actionPolicy.choose(observation) : undefined,
    budget: { maxDepth: 100, maxNodes: useBeam ? 200 : 400, maxApplyCalls: useBeam ? 1000 : 800 },
    beamWidth: 4,
    completeAfterBudget: useBeam,
  });
  let current = result.terminalState;
  const intents: PlayerIntent[] = [...result.intents];
  // 计划返回的是 ACTION 边界前缀；若仍在 ACTION，补一次 SWITCH
  if (!current.finished && current.currentSeat === seat && current.phase === 'ACTION') {
    intents.push({ intentType: 'SWITCH_PHASE' });
    void current;
    current = state;
  }
  return intents;
}

const rows: string[] = [];
const summary = { newWins: 0, baselineWins: 0, draws: 0, unfinished: 0, games: 0 };

for (let game = 0; game < games; game++) {
  const map: MapFullData = pool.rotate(game);
  const seed = `addpoint-only-${game}`;
  const assignments = [
    { seat: 1, playerId: 900001, isAI: false },
    { seat: 2, playerId: 900002, isAI: false },
  ];
  let state = initState({
    map,
    seatAssignments: assignments,
    seed,
    timeSettings: { stepTime: 30, gameTime: 600, additionalTime: 10 },
  }).state;
  const newSeat = game % 2 === 0 ? 1 : 2;
  const sides: Record<number, SideStats> = {
    1: emptySide(newSeat === 1 ? 'new' : 'baseline'),
    2: emptySide(newSeat === 2 ? 'new' : 'baseline'),
  };
  let turns = 0;
  let iterations = 0;
  const maxIterations = Math.max(maxTurns * 6, 60);
  let reason: 'max-turns' | 'finished' | 'stalled' = 'max-turns';

  while (!state.finished && turns < maxTurns && iterations < maxIterations) {
    iterations++;
    const seat = state.currentSeat;
    if (state.phase === 'ADD_POINT') {
      const before = state;
      const stats = sides[seat];
      stats.addPointPhases++;
      if (seat === newSeat) {
        if (newMode === 'pair' && pairPolicy) {
          const plan = await pairPolicy.planWithFill(state, seat);
          state = applyIntents(state, seat, plan.intents, stats);
        } else if (newMode === 'fill') {
          let current = applyAllocationIntents(state, seat, defenseOnlyAllocation(state, seat));
          if (!current.finished && current.currentSeat === seat && current.phase === 'ADD_POINT') {
            current = applyAllocationIntents(current, seat, exposedFill(current, seat));
          }
          if (!current.finished && current.currentSeat === seat && current.phase === 'ADD_POINT') {
            const switched = applyIntent(current, { actor: { kind: 'PLAYER', seat }, intent: { intentType: 'SWITCH_PHASE' } });
            if (switched.ok) current = switched.state;
          }
          state = current;
        } else if (newMode === 'teacher') {
          const intents = await teacherPlan(state, seat);
          state = applyIntents(state, seat, intents, stats);
        } else if (newMode === 'heuristic') {
          const evaluation = heuristic.evaluate(state, seat);
          state = applyIntents(state, seat, evaluation.representativePlan ?? [], stats);
        } else {
          const plan = await newPolicy.plan(state, seat, {
            blendHeuristic: newMode === 'hybrid',
            fill: newMode === 'onnx-save' ? false : true,
            threshold: newMode === 'onnx-t06' ? 0.6 : undefined,
          });
          state = applyIntents(state, seat, plan.intents, stats);
        }
      } else if (baselineMode === 'pair' && pairPolicy) {
        const plan = await pairPolicy.planWithFill(state, seat);
        state = applyIntents(state, seat, plan.intents, stats);
      } else if (baselineMode === 'teacher') {
        const intents = await teacherPlan(state, seat);
        state = applyIntents(state, seat, intents, stats);
      } else if (baselineMode === 'onnx') {
        const plan = await newPolicy.plan(state, seat, { blendHeuristic: false });
        state = applyIntents(state, seat, plan.intents, stats);
      } else if (baselineMode === 'all_one') {
        const ctx = buildAddPointContext(state, seat);
        const best = [...ctx.targetInfo].sort((a, b) =>
          (b.defenseDeficit * 2 + b.attackThreshold + (b.frontline ? 3 : 0) + b.strength * 0.01) -
          (a.defenseDeficit * 2 + a.attackThreshold + (a.frontline ? 3 : 0) + a.strength * 0.01),
        )[0];
        const intents = best
          ? allocationToIntents(new Map([[best.tile, ctx.points]]), ctx.points)
          : [{ intentType: 'SWITCH_PHASE' as const }];
        state = applyIntents(state, seat, intents, stats);
      } else {
        const evaluation = heuristic.evaluate(state, seat);
        state = applyIntents(state, seat, evaluation.representativePlan ?? [], stats);
      }
      if (!state.finished && state.currentSeat === seat && state.phase === 'ADD_POINT') {
        state = applyIntents(state, seat, [{ intentType: 'SWITCH_PHASE' }], stats);
      }
      if (state === before) {
        reason = 'stalled';
        break;
      }
      turns++;
      continue;
    }
    if (state.phase !== 'ACTION') {
      reason = 'stalled';
      break;
    }
    const beforeTurn = state.turn;
    const beforeSeat = state.currentSeat;
    const beforeState = state;
    const intents = await actionPlan(state, seat);
    state = applyIntents(state, seat, intents, sides[seat]);
    if (state.turn !== beforeTurn || state.currentSeat !== beforeSeat) turns++;
    if (state === beforeState) {
      reason = 'stalled';
      break;
    }
  }
  if (state.finished) reason = 'finished';

  const teamOf = (seat: number): number => state.forces.find((force) => force.seat === seat)?.team ?? -1;
  const newTeam = teamOf(newSeat);
  const winner = state.winningTeam;
  let result: 'new' | 'baseline' | 'draw' | 'unfinished';
  if (!state.finished || winner === null || winner < 0) {
    result = state.finished ? 'draw' : 'unfinished';
  } else {
    result = winner === newTeam ? 'new' : 'baseline';
  }
  summary.games++;
  if (result === 'new') summary.newWins++;
  else if (result === 'baseline') summary.baselineWins++;
  else if (result === 'draw') summary.draws++;
  else summary.unfinished++;

  rows.push(JSON.stringify({
    game,
    mapId: map.id,
    seed,
    newSeat,
    turns,
    reason,
    result,
    winningTeam: winner,
    sides: [sides[1], sides[2]],
  }));
}

writeFileSync(output, rows.length > 0 ? `${rows.join('\n')}\n` : '');
console.log(JSON.stringify({ games, maxTurns, mode, baselineMode, newMode, model: modelFile, actionModel: actionModelFile || null, output, summary }));
