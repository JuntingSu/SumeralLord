// helpers.ts — 测试用局面构造（1v1）
import type { GameState, SoldierState, TileState } from '@dl/shared';

export function soldier(owner: number, strength: number, isLinked: boolean, hasMovement = false): SoldierState {
  return { owner, strength, isLinked, hasMovement, counter: isLinked ? 1_000_000_000 : 1 };
}

export interface TileSpec {
  terrain: number;
  soldier?: SoldierState | null;
}

export function state1v1(opts: {
  rows: number;
  columns: number;
  tiles: TileSpec[];
  turn?: number;
  currentSeat?: number;
  phase?: GameState['phase'];
  points?: [number, number];
  alive?: [boolean, boolean];
}): GameState {
  const tiles: TileState[] = opts.tiles.map((t) => ({ terrain: t.terrain, soldier: t.soldier ?? null }));
  if (tiles.length !== opts.rows * opts.columns) throw new Error('tiles 数量不符');
  const [p1, p2] = opts.points ?? [0, 0];
  const [a1, a2] = opts.alive ?? [true, true];
  return {
    rows: opts.rows,
    columns: opts.columns,
    cylindrical: false,
    seed: 'test',
    turn: opts.turn ?? 1,
    currentSeat: opts.currentSeat ?? 1,
    phase: opts.phase ?? 'ACTION',
    forces: [
      { seat: 1, team: 1, name: 'A', flag: 1, playerId: 900001, isAI: false, computer: 2, exists: true, alive: a1, points: p1 },
      { seat: 2, team: 2, name: 'B', flag: 2, playerId: 900002, isAI: false, computer: 2, exists: true, alive: a2, points: p2 },
    ],
    tiles,
    timeSettings: { stepTime: 30, gameTime: 600, additionalTime: 10 },
    finished: false,
    winners: null,
    winningTeam: null,
  };
}

/** 单行棋盘（rows=1，邻接仅左右），用于精确控制据点威胁 */
export function rowState(
  cells: TileSpec[],
  extra?: {
    turn?: number;
    currentSeat?: number;
    phase?: GameState['phase'];
    points?: [number, number];
    alive?: [boolean, boolean];
  },
): GameState {
  return state1v1({ rows: 1, columns: cells.length, tiles: cells, ...extra });
}
