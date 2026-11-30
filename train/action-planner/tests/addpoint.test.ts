import { describe, expect, it } from 'vitest';
import type { GameState } from '@dl/shared';
import {
  ADD_POINT_TARGET_DIM,
  addPointStateFeatures,
  addPointTargetFeatures,
  allocationOfIntents,
  allocationToIntents,
  buildAddPointContext,
} from '../lib/addpoint.js';
import { HeuristicAddPointEvaluator } from '../lib/addpoint-heuristic.js';
import { projectAmounts } from '../lib/addpoint-onnx.js';

function stateFixture(): GameState {
  const soldier = (owner: number, strength: number, isLinked: boolean) => ({
    owner,
    strength,
    isLinked,
    hasMovement: false,
    counter: 1,
  });
  return {
    rows: 3,
    columns: 3,
    cylindrical: false,
    seed: 'test',
    turn: 1,
    currentSeat: 1,
    phase: 'ADD_POINT',
    forces: [
      { seat: 1, team: 1, name: 'a', flag: 1, playerId: 1, isAI: false, computer: 1, exists: true, alive: true, points: 5 },
      { seat: 2, team: 2, name: 'b', flag: 2, playerId: 2, isAI: false, computer: 1, exists: true, alive: true, points: 0 },
    ],
    tiles: [
      { terrain: 1, soldier: soldier(1, 2, true) },
      { terrain: 0, soldier: soldier(1, 1, true) },
      { terrain: 0, soldier: soldier(1, 1, true) },
      { terrain: 0, soldier: null },
      { terrain: 0, soldier: soldier(2, 3, false) },
      { terrain: 0, soldier: null },
      { terrain: 3, soldier: null },
      { terrain: 0, soldier: null },
      { terrain: 0, soldier: null },
    ],
    timeSettings: { stepTime: 30, gameTime: 600, additionalTime: 10 },
    finished: false,
    winners: null,
    winningTeam: null,
  };
}

describe('addpoint features', () => {
  it('builds stable feature dimensions', () => {
    const state = stateFixture();
    const ctx = buildAddPointContext(state, 1);
    expect(ctx.targets).toEqual([0, 1, 2]);
    expect(addPointStateFeatures(ctx).length).toBeGreaterThan(20);
    for (const info of ctx.targetInfo) {
      expect(addPointTargetFeatures(ctx, info)).toHaveLength(ADD_POINT_TARGET_DIM);
    }
  });

  it('round-trips allocations through intents', () => {
    const intents = [
      { intentType: 'ADD_POINT' as const, coordinate: 7, amount: 2 },
      { intentType: 'ADD_POINT' as const, coordinate: 3, amount: 1 },
      { intentType: 'ADD_POINT' as const, coordinate: 7, amount: 1 },
      { intentType: 'SWITCH_PHASE' as const },
    ];
    const allocation = allocationOfIntents(stateFixture(), 1, intents);
    expect(allocation.get(7)).toBe(3);
    expect(allocation.get(3)).toBe(1);
    const decoded = allocationToIntents(allocation, 5);
    expect(decoded).toEqual([
      { intentType: 'ADD_POINT', coordinate: 3, amount: 1 },
      { intentType: 'ADD_POINT', coordinate: 7, amount: 3 },
      { intentType: 'SWITCH_PHASE' },
    ]);
  });
});

describe('addpoint heuristic', () => {
  it('spends the budget and ends the phase', () => {
    const state = stateFixture();
    const result = new HeuristicAddPointEvaluator().evaluate(state, 1);
    expect(result.complete).toBe(true);
    expect(result.endState).toBeDefined();
    const force = result.endState!.forces.find((item) => item.seat === 1);
    expect(force?.points).toBe(0);
    expect(result.representativePlan?.length).toBeGreaterThan(0);
  });

  it('projects over-budget allocations from lowest priority', () => {
    expect(projectAmounts([10, 10, 10], [0.9, 0.5, 0.1], 12, true)).toEqual([10, 2, 0]);
    expect(projectAmounts([1, 1, 1], [0.9, 0.5, 0.1], 10, true)).toEqual([8, 1, 1]);
    expect(projectAmounts([1, 1, 1], [0.9, 0.5, 0.1], 10, false)).toEqual([1, 1, 1]);
  });
});
