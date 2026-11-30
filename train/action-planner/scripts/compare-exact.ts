import { applyIntent, initState } from '@dl/shared';
import type { GameState } from '@dl/shared';
import { enumerateActionCandidates } from '../lib/candidates.js';
import { exactStateKey } from '../lib/state-key.js';
import { isActionTerminal } from '../lib/reducer.js';
import { makeTestMap } from '../tests/helpers.js';

const maxDepth = Number(process.argv[2] ?? 5);
const initial = initState({
  map: makeTestMap(5, 5),
  seatAssignments: [
    { seat: 1, playerId: 1001, isAI: false },
    { seat: 2, playerId: 1002, isAI: false },
  ],
  seed: 'exact-compare',
  timeSettings: { stepTime: 30, gameTime: 600, additionalTime: 10 },
}).state;
const seat = initial.currentSeat;
const terminals = new Set<string>();
const visited = new Set<string>();
let nodes = 0;
function dfs(state: GameState, depth: number): void {
  nodes++;
  const key = exactStateKey(state);
  if (isActionTerminal(state, seat)) {
    terminals.add(key);
    return;
  }
  if (depth >= maxDepth || visited.has(key)) return;
  visited.add(key);
  for (const candidate of enumerateActionCandidates(state)) {
    const result = applyIntent(state, { actor: { kind: 'PLAYER', seat }, intent: candidate.intent });
    if (result.ok) dfs(result.state, depth + 1);
  }
}
dfs(initial, 0);
process.stdout.write(JSON.stringify({ maxDepth, nodes, visited: visited.size, terminals: terminals.size }) + '\n');
