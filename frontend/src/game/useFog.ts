// 对局页共用的战争迷雾计算：一次 computeFog 同时产出 levels 与 explored。
// 原实现两次以相同参数调用 computeFog（一次取 levels、一次取 explored），这里合并。
import { useEffect, useMemo, useState } from 'react';
import type { GameState, MapFullData, TerrainRuntimeDef } from '@dl/shared';
import { computeFog, type FogLevel } from './fog';

export interface UseFogOptions {
  board: GameState | null;
  map: (MapFullData & { terrain_defs?: TerrainRuntimeDef[] }) | null;
  mySeat: number | null;
  isSpectator: boolean;
  fogMode: boolean;
}

export interface UseFogResult {
  fogLevels: FogLevel[] | null;
  /** 迷雾是否实际改变了画面（决定是否渲染迷雾层） */
  fogActive: boolean;
}

export function useFog({ board, map, mySeat, isSpectator, fogMode }: UseFogOptions): UseFogResult {
  const [explored, setExplored] = useState<Set<number>>(() => new Set());

  const fogEnabled = fogMode && !isSpectator;

  const mySoldierTiles = useMemo(() => {
    if (!board || mySeat === null) return [];
    const tiles: number[] = [];
    board.tiles.forEach((t, i) => {
      if (t.soldier && t.soldier.owner === mySeat) tiles.push(i);
    });
    return tiles;
  }, [board, mySeat]);

  // 一次计算同时得到 levels 与新的 explored
  const computed = useMemo(() => {
    if (!board) return null;
    return computeFog(
      board.rows,
      board.columns,
      board.cylindrical,
      mySoldierTiles,
      fogEnabled,
      explored,
      board.fogOverrides,
      (i) => board.tiles[i].terrain,
      map?.terrain_defs ?? null,
    );
  }, [board, mySoldierTiles, fogEnabled, explored, map]);

  // 跨回合已探索记忆（渲染期外更新）
  useEffect(() => {
    if (!computed) return;
    setExplored((prev) => (prev === computed.explored ? prev : computed.explored));
  }, [computed]);

  const fogLevels = computed?.levels ?? null;
  const fogActive =
    !isSpectator && (fogEnabled || (fogLevels?.some((l) => l !== 'visible') ?? false));

  return { fogLevels, fogActive };
}
