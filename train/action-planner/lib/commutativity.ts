import type { GameState } from '@dl/shared';
import { applyPlannerIntent } from './reducer.js';
import { exactStateKey } from './state-key.js';
import type { ActionCandidate, ActionIntent } from './types.js';

export type CommutativityKind =
  | 'COMMUTE'
  | 'ORDER_SENSITIVE'
  | 'ONE_ORDER_ONLY'
  | 'GLOBAL_BARRIER';

export interface CommutativityResult {
  kind: CommutativityKind;
  ab?: GameState;
  ba?: GameState;
}

function isGlobalBarrier(state: GameState, intent: ActionIntent, chain: readonly { kind: string }[]): boolean {
  if (intent.intentType === 'SWITCH_PHASE') return true;
  if (state.finished || state.phase !== 'ACTION') return true;
  return chain.some((event) =>
    event.kind === 'FORCE_CLEAR' || event.kind === 'VICTORY' || event.kind === 'END_TURN',
  );
}

export function compareIntentOrder(
  state: GameState,
  seat: number,
  a: ActionIntent,
  b: ActionIntent,
): CommutativityResult {
  const firstA = applyPlannerIntent(state, seat, a);
  const firstB = applyPlannerIntent(state, seat, b);
  if (!firstA.result.ok && !firstB.result.ok) return { kind: 'ONE_ORDER_ONLY' };
  if (!firstA.result.ok || !firstB.result.ok) return { kind: 'ONE_ORDER_ONLY' };

  const barrier =
    isGlobalBarrier(firstA.result.state, a, firstA.result.chain) ||
    isGlobalBarrier(firstB.result.state, b, firstB.result.chain);
  if (barrier) return { kind: 'GLOBAL_BARRIER' };

  const secondAB = applyPlannerIntent(firstA.result.state, seat, b);
  const secondBA = applyPlannerIntent(firstB.result.state, seat, a);
  if (!secondAB.result.ok || !secondBA.result.ok) return { kind: 'ONE_ORDER_ONLY' };
  if (secondAB.terminal || secondBA.terminal) return { kind: 'GLOBAL_BARRIER' };
  const ab = secondAB.result.state;
  const ba = secondBA.result.state;
  return {
    kind: exactStateKey(ab) === exactStateKey(ba) ? 'COMMUTE' : 'ORDER_SENSITIVE',
    ab,
    ba,
  };
}

export function canonicalCandidates(candidates: readonly ActionCandidate[]): ActionCandidate[] {
  return [...candidates].sort((a, b) => a.key.localeCompare(b.key));
}
