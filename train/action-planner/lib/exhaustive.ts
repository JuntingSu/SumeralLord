import { applyIntent } from '@dl/shared';
import type { GameState } from '@dl/shared';
import { enumerateActionCandidates } from './candidates.js';
import { exactStateKey } from './state-key.js';
import { isActionTerminal } from './reducer.js';

export interface ExhaustiveOptions {
  maxDepth: number;
  deduplicateStates?: boolean;
}

export interface ExhaustiveResult {
  terminalKeys: Set<string>;
  visitedKeys: Set<string>;
  nodes: number;
}

/** Small-position oracle: enumerate ACTION terminal states, optionally with a transposition table. */
export function enumerateActionTerminalKeys(
  start: GameState,
  options: ExhaustiveOptions,
): ExhaustiveResult {
  const seat = start.currentSeat;
  const terminalKeys = new Set<string>();
  const visitedKeys = new Set<string>();
  let nodes = 0;
  const dfs = (state: GameState, depth: number): void => {
    nodes++;
    const key = exactStateKey(state);
    if (isActionTerminal(state, seat)) {
      terminalKeys.add(key);
      return;
    }
    if (depth >= options.maxDepth) return;
    if (options.deduplicateStates && visitedKeys.has(key)) return;
    if (options.deduplicateStates) visitedKeys.add(key);
    for (const candidate of enumerateActionCandidates(state)) {
      const result = applyIntent(state, {
        actor: { kind: 'PLAYER', seat },
        intent: candidate.intent,
      });
      if (result.ok) dfs(result.state, depth + 1);
    }
  };
  dfs(start, 0);
  return { terminalKeys, visitedKeys, nodes };
}
