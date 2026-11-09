// 随机地图生成器：平移自 mapeditor/js/generator.js。
// 邻居表按旧实现原样保留，保证同一随机序列下产出与旧编辑器一致。
import type { BattlefieldTile, MapFileData } from '@dl/shared';
import { DEFAULT_STRENGTH, TERRAIN, TILE_OWNER } from './constants';
import { createDefaultMap } from './map';

export type GeneratorMode = 'plain' | 'random' | 'river' | 'pvp';

export interface GenerateOptions {
  row: number;
  column: number;
  playerNum: number;
  mode: GeneratorMode;
}

export type Rng = () => number;

const WEIGHTS: Record<GeneratorMode, number[]> = {
  random: [1, 1, 1, 1, 1],
  plain: [0.58, 0.02, 0.16, 0.24, 0],
  river: [0.33, 0.02, 0.65, 0, 0],
  pvp: [0.35, 0, 0.5, 0.15, 0],
};

const MODE_TITLES: Record<GeneratorMode, string> = {
  random: '随机地图-破碎',
  plain: '随机地图-均衡',
  river: '随机地图-河谷',
  pvp: '随机地图-对局',
};

const CODE_ORDER = [TERRAIN.PLAIN, TERRAIN.CITY, TERRAIN.OCEAN, TERRAIN.MOUNTAIN, TERRAIN.VOID];
const WALKABLE = new Set<number>([TERRAIN.PLAIN, TERRAIN.CITY, TERRAIN.OCEAN]);
const LINKABLE = new Set<number>([TERRAIN.PLAIN, TERRAIN.CITY]);

const NEIGHBORS: Array<Array<[number, number]>> = [
  [
    [1, 0],
    [-1, 0],
    [0, -1],
    [-1, -1],
    [0, 1],
    [-1, 1],
  ],
  [
    [1, 0],
    [-1, 0],
    [1, -1],
    [0, -1],
    [1, 1],
    [0, 1],
  ],
];

function neighborsOf(r: number, c: number, row: number, column: number): number[] {
  const out: number[] = [];
  for (const [dr, dc] of NEIGHBORS[r % 2]) {
    const nr = r + dr;
    const nc = c + dc;
    if (nr >= 0 && nr < row && nc >= 0 && nc < column) out.push(nr * column + nc);
  }
  return out;
}

function connected(terrain: number[], row: number, column: number): boolean {
  let start = -1;
  for (let i = 0; i < terrain.length; i += 1) {
    if (WALKABLE.has(terrain[i])) {
      start = i;
      break;
    }
  }
  if (start < 0) return false;
  const visited = new Uint8Array(terrain.length);
  const stack = [start];
  visited[start] = 1;
  while (stack.length) {
    const idx = stack.pop() as number;
    const r = Math.floor(idx / column);
    const c = idx % column;
    for (const n of neighborsOf(r, c, row, column)) {
      if (!visited[n] && WALKABLE.has(terrain[n])) {
        visited[n] = 1;
        stack.push(n);
      }
    }
  }
  for (let i = 0; i < terrain.length; i += 1) {
    if (WALKABLE.has(terrain[i]) && !visited[i]) return false;
  }
  return true;
}

function weightedChoice(weights: number[], rng: Rng): number {
  const total = weights.reduce((a, b) => a + b, 0);
  let r = rng() * total;
  for (let i = 0; i < weights.length; i += 1) {
    r -= weights[i];
    if (r < 0) return i;
  }
  return weights.length - 1;
}

function shuffle<T>(arr: T[], rng: Rng): T[] {
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/** 生成随机地图；每势力一个初始驻军点（保留原地形，不强制据点） */
export function generate(opts: GenerateOptions, rng: Rng = Math.random): MapFileData {
  const { row, column, mode } = opts;
  const playerNum = Math.max(1, opts.playerNum);
  const weights = WEIGHTS[mode] || WEIGHTS.random;
  const size = row * column;
  const map = createDefaultMap(row, column, playerNum);
  map.title = MODE_TITLES[mode] || '随机地图';

  let terrain: number[] = [];
  for (let attempt = 0; attempt < 500; attempt += 1) {
    terrain = Array.from({ length: size }, () => CODE_ORDER[weightedChoice(weights, rng)]);
    if (connected(terrain, row, column)) break;
  }

  for (let i = 0; i < size; i += 1) {
    map.battlefield[i] = [terrain[i], TILE_OWNER.EMPTY, 0];
  }

  const primary: number[] = [];
  const secondary: number[] = [];
  for (let i = 0; i < size; i += 1) {
    if (LINKABLE.has(terrain[i])) primary.push(i);
    else if (WALKABLE.has(terrain[i])) secondary.push(i);
  }
  const candidates = [...shuffle(primary, rng), ...shuffle(secondary, rng)];
  const picked = candidates.slice(0, playerNum);
  const used = new Set(picked);
  let extra = playerNum - picked.length;
  while (extra > 0) {
    const idx = Math.floor(rng() * size);
    if (!used.has(idx)) {
      picked.push(idx);
      used.add(idx);
      extra -= 1;
    }
  }
  for (let i = 0; i < playerNum; i += 1) {
    const idx = picked[i];
    map.battlefield[idx] = [terrain[idx], i + 1, DEFAULT_STRENGTH] as BattlefieldTile;
  }
  return map;
}
