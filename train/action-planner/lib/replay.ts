import { initState, applyIntent } from '@dl/shared';
import type { GameEvent, GameState, PlayerIntent } from '@dl/shared';
import { parseLogText } from '../../il-ppo/env/env.js';
import type { ParsedLogData, ReplayIntent } from '../../il-ppo/env/env.js';
import { exactStateKey } from './state-key.js';
import type { ActionIntent, ActionTerminalReason } from './types.js';

export interface ActionPhaseExample {
  gameId: string;
  mapId: string;
  phaseIndex: number;
  seat: number;
  turn: number;
  startState: GameState;
  endState: GameState;
  rawIntents: ActionIntent[];
  chains: GameEvent[][];
  terminalReason: ActionTerminalReason | 'LOG_END' | 'REPLAY_REJECT';
  complete: boolean;
  startKey: string;
  endKey: string;
  rejected?: { intentIndex: number; reason: string; intent: PlayerIntent };
}

interface ActivePhase {
  gameId: string;
  mapId: string;
  phaseIndex: number;
  seat: number;
  turn: number;
  startState: GameState;
  rawIntents: ActionIntent[];
  chains: GameEvent[][];
}

function terminalReason(chain: readonly GameEvent[], intent: PlayerIntent, after: GameState): ActionTerminalReason {
  if (after.finished) return chain.some((event) => event.kind === 'VICTORY') ? 'VICTORY' : 'FORCE_CLEAR';
  if (intent.intentType === 'SWITCH_PHASE') return 'EXPLICIT_SWITCH';
  return 'AUTO_SKIP';
}

function isActionIntent(intent: PlayerIntent): intent is ActionIntent {
  return intent.intentType === 'MOVE' || intent.intentType === 'ATTACK' || intent.intentType === 'SWITCH_PHASE';
}

function finalize(
  active: ActivePhase,
  endState: GameState,
  reason: ActionPhaseExample['terminalReason'],
  complete: boolean,
  rejected?: ActionPhaseExample['rejected'],
): ActionPhaseExample {
  return {
    gameId: active.gameId,
    mapId: active.mapId,
    phaseIndex: active.phaseIndex,
    seat: active.seat,
    turn: active.turn,
    startState: active.startState,
    endState,
    rawIntents: [...active.rawIntents],
    chains: active.chains.map((chain) => [...chain]),
    terminalReason: reason,
    complete,
    startKey: exactStateKey(active.startState),
    endKey: exactStateKey(endState),
    rejected,
  };
}

export interface ActionPhaseExtraction {
  examples: ActionPhaseExample[];
  /** 重放结束时的真实局面（可能未结束：step/turn cap）。value 标签从这里取。 */
  finalState: GameState;
}

/** Rebuild ACTION phase segments from the original intent stream, using shared reducer only. */
export function extractActionPhases(parsed: ParsedLogData): ActionPhaseExample[] {
  return extractActionPhasesWithFinal(parsed).examples;
}

/** Same as extractActionPhases, but also returns the final replayed state for outcome labels. */
export function extractActionPhasesWithFinal(parsed: ParsedLogData): ActionPhaseExtraction {
  const initialized = initState({
    map: parsed.start.map,
    seatAssignments: parsed.start.seatAssignments,
    spawnAssignments: parsed.start.spawnAssignments,
    seed: parsed.start.seed,
    timeSettings: parsed.start.timeSettings,
  });
  let state = initialized.state;
  let active: ActivePhase | null = null;
  let phaseIndex = 0;
  const out: ActionPhaseExample[] = [];
  const gameId = parsed.start.gameId ?? '';
  const mapId = parsed.start.map.id;

  const closeIfNeeded = (next: GameState, intent: PlayerIntent, chain: GameEvent[]): void => {
    if (!active || next.phase === 'ACTION' && next.currentSeat === active.seat && !next.finished) return;
    out.push(finalize(active, next, terminalReason(chain, intent, next), true));
    active = null;
    phaseIndex++;
  };

  for (let intentIndex = 0; intentIndex < parsed.intents.length; intentIndex++) {
    const item: ReplayIntent = parsed.intents[intentIndex];
    if (!active && state.phase === 'ACTION' && !state.finished) {
      active = {
        gameId,
        mapId,
        phaseIndex,
        seat: state.currentSeat,
        turn: state.turn,
        startState: state,
        rawIntents: [],
        chains: [],
      };
    }

    const result = applyIntent(state, {
      actor: { kind: 'PLAYER', seat: item.fromSeat },
      intent: item.intent,
    });
    if (!result.ok) {
      if (active) {
        out.push(finalize(active, state, 'REPLAY_REJECT', false, {
          intentIndex,
          reason: result.reason,
          intent: item.intent,
        }));
        active = null;
        phaseIndex++;
      }
      continue;
    }

    if (active && item.fromSeat === active.seat && isActionIntent(item.intent)) {
      active.rawIntents.push(item.intent);
      active.chains.push(result.chain);
    }
    state = result.state;
    closeIfNeeded(state, item.intent, result.chain);
    if (state.finished) break;
  }

  if (active) out.push(finalize(active, state, 'LOG_END', false));
  return { examples: out, finalState: state };
}

export function extractActionPhasesFromText(text: string): ActionPhaseExample[] | null {
  const parsed = parseLogText(text);
  return parsed ? extractActionPhases(parsed) : null;
}

export function extractActionPhasesWithFinalFromText(text: string): ActionPhaseExtraction | null {
  const parsed = parseLogText(text);
  return parsed ? extractActionPhasesWithFinal(parsed) : null;
}
