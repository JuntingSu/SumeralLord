import { listAiActions } from '@dl/shared';
import type { BoardGeometry, GameState } from '@dl/shared';
import { planIntentKey } from './state-key.js';
import type { ActionCandidate, ActionIntent } from './types.js';

export function candidateKey(intent: ActionIntent): string {
  if (intent.intentType === 'SWITCH_PHASE') return '2:SWITCH_PHASE';
  const kind = intent.intentType === 'MOVE' ? '0' : '1';
  return `${kind}:${intent.from}:${intent.to}`;
}

/** Enumerate the complete current ACTION frontier; no CAND_CAP truncation. */
export function enumerateActionCandidates(state: GameState): ActionCandidate[] {
  if (state.phase !== 'ACTION' || state.finished) return [];
  const geo: BoardGeometry = {
    rows: state.rows,
    columns: state.columns,
    cylindrical: state.cylindrical,
  };
  const actions = listAiActions(state, state.currentSeat);
  const candidates: ActionCandidate[] = actions.map((action) => {
    const intent: ActionIntent = {
      intentType: action.kind,
      from: action.from,
      to: action.to,
    };
    return { kind: action.kind, intent, key: candidateKey(intent) };
  });
  candidates.push({
    kind: 'SWITCH_PHASE',
    intent: { intentType: 'SWITCH_PHASE' },
    key: candidateKey({ intentType: 'SWITCH_PHASE' }),
  });
  void geo;
  return candidates.sort((a, b) => a.key.localeCompare(b.key));
}

export function candidateIntentKey(candidate: ActionCandidate): string {
  return planIntentKey(candidate.intent);
}
