import type { GameState } from '@dl/shared';
import { stableStringify } from '@dl/shared';

/** Exact key for search deduplication; unlike hashGameState this is collision-free in practice. */
export function exactStateKey(state: GameState): string {
  return stableStringify({
    rows: state.rows,
    columns: state.columns,
    cylindrical: state.cylindrical,
    turn: state.turn,
    currentSeat: state.currentSeat,
    phase: state.phase,
    finished: state.finished,
    winners: state.winners,
    winningTeam: state.winningTeam,
    forces: state.forces.map((f) => [
      f.seat,
      f.team,
      f.playerId,
      f.isAI,
      f.exists,
      f.alive,
      f.points,
    ]),
    tiles: state.tiles.map((tile) =>
      tile.soldier
        ? [
            tile.terrain,
            tile.soldier.owner,
            tile.soldier.strength,
            tile.soldier.isLinked,
            tile.soldier.hasMovement,
            tile.soldier.counter,
          ]
        : [tile.terrain, null],
    ),
  });
}

export function planIntentKey(intent: { intentType: string; from?: number; to?: number }): string {
  return `${intent.intentType}:${intent.from ?? -1}:${intent.to ?? -1}`;
}
