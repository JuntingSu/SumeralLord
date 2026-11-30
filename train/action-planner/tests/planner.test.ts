import { describe, expect, it } from 'vitest';
import { applyIntent, initState } from '@dl/shared';
import {
  AllocationPotentialEvaluator,
  candidateFeatures,
  enumerateActionTerminalKeys,
  compareIntentOrder,
  enumerateActionCandidates,
  exactStateKey,
  planAction,
  replayActionPlan,
  stateFeatures,
} from '../lib/index.js';
import { makeTestMap } from './helpers.js';

const assignments = [
  { seat: 1, playerId: 1001, isAI: false },
  { seat: 2, playerId: 1002, isAI: false },
];
const settings = { stepTime: 30, gameTime: 600, additionalTime: 10 };

function freshActionState() {
  return initState({ map: makeTestMap(), seatAssignments: assignments, seed: 'planner-test', timeSettings: settings }).state;
}

describe('action planner', () => {
  it('enumerates current ACTION candidates and always includes SWITCH_PHASE', () => {
    const state = freshActionState();
    expect(state.phase).toBe('ACTION');
    const candidates = enumerateActionCandidates(state);
    expect(candidates.some((candidate) => candidate.intent.intentType === 'SWITCH_PHASE')).toBe(true);
    expect(candidates.every((candidate) => candidate.kind === 'MOVE' || candidate.kind === 'ATTACK' || candidate.kind === 'SWITCH_PHASE')).toBe(true);
  });

  it('returns an atomic plan that replays to the ACTION boundary', async () => {
    const state = freshActionState();
    const result = await planAction(state, { mode: 'first-valid' });
    const replay = replayActionPlan(state, state.currentSeat, result.intents);
    expect(replay.ok).toBe(true);
    expect(exactStateKey(replay.state)).toBe(exactStateKey(result.terminalState));
    expect(result.terminalState.phase).not.toBe('ACTION');
  });

  it('uses the injected continuation evaluator at a boundary', async () => {
    const state = freshActionState();
    let calls = 0;
    const result = await planAction(state, {
      mode: 'first-valid',
      continuation: {
        evaluate(input) {
          calls++;
          expect(input.phase).not.toBe('ACTION');
          return {
            scalarValue: 0,
            features: {},
            complete: true,
            source: 'critic',
            version: 'test',
          };
        },
      },
    });
    expect(calls).toBe(1);
    expect(result.continuation?.version).toBe('test');
  });

  it('does not claim exhaustive search when depth budget is exhausted', async () => {
    const state = freshActionState();
    const result = await planAction(state, { mode: 'exact-small', budget: { maxDepth: 0 } });
    expect(result.diagnostics.searchComplete).toBe(false);
    expect(result.diagnostics.budgetExhausted).toBe(true);
  });

  it('enforces maxDepth in first-valid and beam instead of ignoring it', async () => {
    const state = freshActionState();
    const firstValid = await planAction(state, { mode: 'first-valid', budget: { maxDepth: 0 } });
    expect(firstValid.intents).toHaveLength(0);
    expect(firstValid.diagnostics.budgetExhausted).toBe(true);
    const beam = await planAction(state, { mode: 'beam', beamWidth: 2, budget: { maxDepth: 0 } });
    expect(beam.intents).toHaveLength(0);
    expect(beam.diagnostics.searchComplete).toBe(false);
    expect(beam.diagnostics.budgetExhausted).toBe(true);
  });

  it('returns the applied prefix instead of an empty plan when the apply budget runs out', async () => {
    const state = freshActionState();
    const result = await planAction(state, { mode: 'first-valid', budget: { maxApplyCalls: 1 } });
    expect(result.diagnostics.budgetExhausted).toBe(true);
    expect(result.intents.length).toBeGreaterThan(0);
    expect(replayActionPlan(state, state.currentSeat, result.intents).ok).toBe(true);
  });

  it('counts continuation calls only when an evaluator is injected', async () => {
    const state = freshActionState();
    const result = await planAction(state, { mode: 'first-valid' });
    expect(result.diagnostics.continuationCalls).toBe(0);
  });

  it('scores a finished state from the requested seat instead of currentSeat', () => {
    const base = freshActionState();
    const finished = { ...base, finished: true, winningTeam: 2, currentSeat: 2 };
    const evaluator = new AllocationPotentialEvaluator({ maxPlans: 2 });
    expect(evaluator.evaluate(finished, 1).scalarValue).toBeLessThan(0);
    expect(evaluator.evaluate(finished, 2).scalarValue).toBeGreaterThan(0);
  });

  it('completes the phase with a rollout after the search budget when asked', async () => {
    const state = freshActionState();
    const result = await planAction(state, {
      mode: 'beam',
      beamWidth: 2,
      budget: { timeBudgetMs: 0 },
      completeAfterBudget: true,
    });
    expect(result.diagnostics.budgetExhausted).toBe(true);
    expect(result.intents.length).toBeGreaterThan(0);
    expect(result.terminalState.phase).not.toBe('ACTION');
    expect(replayActionPlan(state, state.currentSeat, result.intents).ok).toBe(true);
  });

  it('rejects a start state that is not an ACTION boundary', async () => {
    const start = freshActionState();
    const switched = applyIntent(start, {
      actor: { kind: 'PLAYER', seat: start.currentSeat },
      intent: { intentType: 'SWITCH_PHASE' },
    });
    expect(switched.ok).toBe(true);
    await expect(planAction(switched.state)).rejects.toThrow(/requires ACTION/);
  });

  it('keeps the ONNX feature contract at 21 state / 17 candidate dimensions', () => {
    const state = freshActionState();
    expect(stateFeatures(state, state.currentSeat)).toHaveLength(21);
    for (const candidate of enumerateActionCandidates(state)) {
      expect(candidateFeatures(state, candidate)).toHaveLength(17);
    }
  });

  it('beam ranks its frontier with the continuation evaluator when asked', async () => {
    const state = freshActionState();
    const result = await planAction(state, {
      mode: 'beam',
      beamWidth: 4,
      frontierValue: 'continuation',
      continuation: new AllocationPotentialEvaluator({ maxPlans: 4 }),
      budget: { maxDepth: 8, maxApplyCalls: 200 },
    });
    expect(replayActionPlan(state, state.currentSeat, result.intents).ok).toBe(true);
    expect(result.diagnostics.continuationCalls).toBeGreaterThanOrEqual(result.diagnostics.leafEvaluations);
    expect(result.diagnostics.leafEvaluations).toBeGreaterThan(0);
  });

  it('scores terminal candidates through the injected value batch', async () => {
    const state = freshActionState();
    let scored = 0;
    const result = await planAction(state, {
      mode: 'beam',
      beamWidth: 4,
      budget: { maxDepth: 8, maxApplyCalls: 80 },
      terminalSelection: 'learned',
      valueBatch: async (states) => {
        scored += states.length;
        return states.map(() => 0);
      },
    });
    expect(scored).toBeGreaterThan(0);
    expect(replayActionPlan(state, state.currentSeat, result.intents).ok).toBe(true);
  });

  it('compares two orders through the reducer instead of geometry only', () => {
    const state = freshActionState();
    const candidates = enumerateActionCandidates(state).filter((candidate) => candidate.intent.intentType !== 'SWITCH_PHASE');
    if (candidates.length >= 2) {
      const result = compareIntentOrder(state, state.currentSeat, candidates[0].intent, candidates[1].intent);
      expect(['COMMUTE', 'ORDER_SENSITIVE', 'ONE_ORDER_ONLY', 'GLOBAL_BARRIER']).toContain(result.kind);
    }
  });

  it('deduplicated exhaustive oracle preserves terminal-state keys on the small map', () => {
    const state = freshActionState();
    const raw = enumerateActionTerminalKeys(state, { maxDepth: 4, deduplicateStates: false });
    const deduplicated = enumerateActionTerminalKeys(state, { maxDepth: 4, deduplicateStates: true });
    expect([...deduplicated.terminalKeys].sort()).toEqual([...raw.terminalKeys].sort());
    expect(deduplicated.nodes).toBeLessThanOrEqual(raw.nodes);
  });

  it('allocation potential replays candidate add-point plans', () => {
    let state = freshActionState();
    const switched = applyIntent(state, {
      actor: { kind: 'PLAYER', seat: state.currentSeat },
      intent: { intentType: 'SWITCH_PHASE' },
    });
    expect(switched.ok).toBe(true);
    state = switched.state;
    const evaluation = new AllocationPotentialEvaluator({ maxPlans: 8 }).evaluate(state);
    expect(evaluation.source).toBe('allocation-potential');
    expect(Number.isFinite(evaluation.scalarValue)).toBe(true);
  });
});
