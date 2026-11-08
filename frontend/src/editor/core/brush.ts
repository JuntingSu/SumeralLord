// 画笔规则：与旧 editor.js 完全一致。
import type { MapFileData } from '@dl/shared';
import { NO_SOLDIER_TERRAIN, TILE_OWNER } from './constants';

export type BrushMode = 'all' | 'terrain' | 'strength';

export interface BrushState {
  terrain: number;
  owner: number;
  strength: number;
  mode: BrushMode;
}

export const DEFAULT_BRUSH: BrushState = {
  terrain: 0,
  owner: TILE_OWNER.EMPTY,
  strength: 5,
  mode: 'all',
};

/** 规则联动：山地/虚空不可驻兵（强制无主+0 兵力）；无主强制 0 兵力 */
export function normalizeTile(
  terrain: number,
  owner: number,
  strength: number,
): [number, number, number] {
  let t = terrain;
  let o = owner;
  let s = strength;
  if (NO_SOLDIER_TERRAIN.has(t)) {
    o = TILE_OWNER.EMPTY;
    s = 0;
  }
  if (o === TILE_OWNER.EMPTY) s = 0;
  return [t, o, s];
}

/** 对一格应用画笔（原地修改 battlefield） */
export function applyBrush(map: MapFileData, index: number, brush: BrushState): void {
  const tile = map.battlefield[index];
  if (!tile) return;
  let t = tile[0];
  let o = tile[1];
  let s = tile[2];
  if (brush.mode === 'all' || brush.mode === 'terrain') t = brush.terrain;
  if (brush.mode === 'all' || brush.mode === 'strength') {
    o = brush.owner;
    s = brush.strength;
  }
  map.battlefield[index] = normalizeTile(t, o, s);
}
