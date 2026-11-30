// 测试用局面构造器：直接拼 GameState，不经过地图初始化
import { COUNTER_INFINITE, TERRAIN } from '@dl/shared';
import type { GameState, SoldierState } from '@dl/shared';

export interface SoldierOpts {
  linked?: boolean;
  movement?: boolean;
  counter?: number;
}

export function createState(opts?: {
  rows?: number;
  columns?: number;
  currentSeat?: number;
  seats?: number[];
}): GameState {
  const rows = opts?.rows ?? 9;
  const columns = opts?.columns ?? 9;
  const seats = opts?.seats ?? [1, 2];
  const forces = seats.map((seat) => ({
    seat,
    team: seat,
    name: `seat${seat}`,
    flag: seat,
    playerId: seat,
    isAI: false,
    computer: 1,
    exists: true,
    alive: true,
    points: 0,
  }));
  return {
    rows,
    columns,
    cylindrical: false,
    seed: 'test',
    turn: 5,
    currentSeat: opts?.currentSeat ?? seats[0]!,
    phase: 'ACTION',
    forces,
    tiles: Array.from({ length: rows * columns }, () => ({ terrain: TERRAIN.PLAIN, soldier: null })),
    timeSettings: { stepTime: 0, gameTime: 0, additionalTime: 0 },
    finished: false,
    winners: null,
    winningTeam: null,
  };
}

export function putSoldier(
  state: GameState,
  tile: number,
  owner: number,
  strength: number,
  opts?: SoldierOpts,
): SoldierState {
  const s: SoldierState = {
    owner,
    strength,
    isLinked: opts?.linked ?? false,
    hasMovement: opts?.movement ?? true,
    counter: opts?.counter ?? 1,
  };
  state.tiles[tile]!.soldier = s;
  return s;
}

export function putCity(
  state: GameState,
  tile: number,
  owner: number,
  strength: number,
  opts?: SoldierOpts,
): SoldierState {
  state.tiles[tile]!.terrain = TERRAIN.CITY;
  return putSoldier(state, tile, owner, strength, { ...opts, counter: opts?.counter ?? COUNTER_INFINITE });
}

/** 空据点（CITY 地形、无兵） */
export function putEmptyCity(state: GameState, tile: number): void {
  state.tiles[tile]!.terrain = TERRAIN.CITY;
  state.tiles[tile]!.soldier = null;
}

export function makeRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}
