// 编辑器地形显示辅助：内置常量 + 当前地图引用的自定义地形元数据。
import type { AssetMeta, MapFileData } from '@dl/shared';
import { TERRAIN_COLORS, TERRAIN_LABELS, TERRAIN_ORDER, terrainImage } from './constants';

export type TerrainMetaMap = Record<number, AssetMeta>;

export function terrainLabel(terrain: number, meta: TerrainMetaMap): string {
  return meta[terrain]?.name ?? TERRAIN_LABELS[terrain] ?? String(terrain);
}

export function terrainThumbUrl(terrain: number, meta: TerrainMetaMap): string | null {
  const asset = meta[terrain];
  return asset ? (asset.previewUrl ?? asset.iconUrl) : null;
}

export function terrainTextureUrl(terrain: number, meta: TerrainMetaMap): string | null {
  const asset = meta[terrain];
  if (asset) return asset.iconUrl ?? asset.previewUrl;
  return terrainImage(terrain);
}

export function terrainColor(terrain: number, meta: TerrainMetaMap): string {
  return meta[terrain] ? '#6b7280' : (TERRAIN_COLORS[terrain] ?? '#888888');
}

/** 调色板顺序：内置在前，自定义槽位按槽位升序 */
export function terrainOrder(map: MapFileData | null): number[] {
  const custom = [...(map?.terrain_refs ?? [])].sort((a, b) => a.slot - b.slot).map((r) => r.slot);
  return [...TERRAIN_ORDER, ...custom];
}
