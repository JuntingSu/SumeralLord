// 逐地块迷雾判定（触发器值读取用）。
// 与前端渲染 computeFog 的 “是否覆盖雾效” 口径一致：explored 仍算有雾。
// 只依赖 GameState：逐地块强制状态、基础迷雾开关、受控势力与其兵的位置。
import { TerrainCatalog } from '../terrain-catalog.js';
import type { GameState } from './types.js';

/** 地块当前是否覆盖迷雾（强制设雾 / 自然迷雾任一来源） */
export function isTileFogged(state: GameState, tile: number): boolean {
  if (!Number.isInteger(tile) || tile < 0 || tile >= state.tiles.length) return false;
  const overrides = state.fogOverrides;
  const perTile = overrides?.tiles?.[tile];
  // 逐地块强制状态最后应用，独立于全局开关
  if (perTile === 'fog') return true;
  if (perTile === 'open') return false;

  const enabled = overrides?.enabled ?? state.fogMode ?? false;
  if (!enabled) return false;
  // 旧「设置迷雾」的显式列表只在迷雾开启时生效；revealed 优先于 hidden
  if (overrides?.revealed.includes(tile)) return false;
  if (overrides?.hidden.includes(tile)) return true;

  const seat = state.controlledSeat;
  if (seat === null) return false;

  const ownedByViewer = (index: number) => state.tiles[index]?.soldier?.owner === seat;
  if (ownedByViewer(tile)) return false;
  const geo = { rows: state.rows, columns: state.columns, cylindrical: state.cylindrical };
  // 自定义地形 reach 参与迷雾；标准六邻始终可见（含全断山地）
  const catalog = new TerrainCatalog(state.terrainDefs ?? []);
  const terrainAt = (index: number) => state.tiles[index].terrain;
  for (let i = 0; i < state.tiles.length; i += 1) {
    if (!ownedByViewer(i)) continue;
    if (catalog.visibleTiles(i, terrainAt, geo).includes(tile)) return false;
  }
  return true;
}
