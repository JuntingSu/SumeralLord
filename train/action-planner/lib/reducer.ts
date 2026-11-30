import { applyIntent } from '@dl/shared';
import type { GameState, ApplyResult } from '@dl/shared';
import type { ActionIntent, ActionTerminalReason } from './types.js';

export interface AppliedAction {
  result: ApplyResult;
  terminal: boolean;
  terminalReason?: ActionTerminalReason;
}

export function isActionTerminal(state: GameState, seat: number): boolean {
  return state.finished || state.currentSeat !== seat || state.phase !== 'ACTION';
}

/** Apply exactly one planner intent; shared reducer remains the sole rule authority. */
export function applyPlannerIntent(state: GameState, seat: number, intent: ActionIntent): AppliedAction {
  const result = applyIntent(state, { actor: { kind: 'PLAYER', seat }, intent });
  if (!result.ok) return { result, terminal: false };
  const terminal = isActionTerminal(result.state, seat);
  if (!terminal) return { result, terminal: false };
  let terminalReason: ActionTerminalReason = 'AUTO_SKIP';
  if (result.state.finished) {
    terminalReason = result.chain.some((event) => event.kind === 'VICTORY') ? 'VICTORY' : 'FORCE_CLEAR';
  } else if (intent.intentType === 'SWITCH_PHASE') {
    terminalReason = 'EXPLICIT_SWITCH';
  }
  return { result, terminal, terminalReason };
}

export function replayActionPlan(
  start: GameState,
  seat: number,
  intents: readonly ActionIntent[],
): { ok: true; state: GameState } | { ok: false; index: number; reason: string; state: GameState } {
  let state = start;
  for (let i = 0; i < intents.length; i++) {
    const applied = applyPlannerIntent(state, seat, intents[i]);
    if (!applied.result.ok) return { ok: false, index: i, reason: applied.result.reason, state };
    state = applied.result.state;
    if (isActionTerminal(state, seat) && i !== intents.length - 1) {
      return { ok: false, index: i + 1, reason: 'PLAN_CONTINUES_AFTER_ACTION_BOUNDARY', state };
    }
  }
  return { ok: true, state };
}
