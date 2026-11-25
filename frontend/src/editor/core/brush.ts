// 画笔规则：地形可“不选择”，归属与兵力始终写入。
import type { MapFileData } from '@dl/shared';
import { NO_SOLDIER_TERRAIN, TILE_OWNER } from './constants';

/** 地形“不选择”：只改写归属与兵力 */
export const TERRAIN_NONE = -1;

export interface BrushState {
  terrain: number;
  owner: number;
  strength: number;
}

export const DEFAULT_BRUSH: BrushState = {
  terrain: 0,
  owner: TILE_OWNER.EMPTY,
  strength: 5,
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

/** 对一格应用画笔（原地修改 battlefield）；地形为 TERRAIN_NONE 时保留原地形 */
export function applyBrush(map: MapFileData, index: number, brush: BrushState): void {
  const tile = map.battlefield[index];
  if (!tile) return;
  const t = brush.terrain >= 0 ? brush.terrain : tile[0];
  map.battlefield[index] = normalizeTile(t, brush.owner, brush.strength);
}
