// 编辑器 I/O：JSON 导入导出、服务器地图/个人作品、地图码、hash。
import { normalizeTerrainRefs, stripJsonComments, type MapFileData, type MapFullData, type MapMeta, type UserMapMeta } from '@dl/shared';
import { getMap, listMaps } from '../../api/map';
import {
  createUserMap,
  getUserMap,
  getUserMapMeta,
  updateUserMap,
} from '../../api/userMaps';
import { decodeMapCode } from '../../lib/mapcode';
import { serialize } from './map';

export interface ParseResult {
  ok: boolean;
  map?: MapFileData;
  error?: string;
}

/** 解析地图 JSON（允许 // 注释；不做结构校验，与旧编辑器一致） */
export function parseMapJson(text: string): ParseResult {
  try {
    const map = JSON.parse(stripJsonComments(text)) as MapFileData;
    normalizeTerrainRefs(map);
    return { ok: true, map };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** 导出为 JSON 文件下载 */
export function downloadMap(map: MapFileData, id: string): void {
  const data = JSON.stringify(serialize(map), null, 2);
  const blob = new Blob([data], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${(id || 'map').replace(/[^a-zA-Z0-9_-]/g, '_')}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function searchMaps(search: string): Promise<MapMeta[]> {
  return listMaps(search.trim() || undefined);
}

export function loadMap(id: string): Promise<MapFullData> {
  return getMap(id).then((map) => {
    normalizeTerrainRefs(map);
    return map;
  });
}

export function loadUserMap(id: string): Promise<MapFullData> {
  return getUserMap(id).then((map) => {
    normalizeTerrainRefs(map);
    return map;
  });
}

export function loadUserMapMeta(id: string): Promise<UserMapMeta> {
  return getUserMapMeta(id);
}

export function createWork(map: MapFileData): Promise<UserMapMeta> {
  return createUserMap(map as unknown as MapFullData);
}

export function updateWork(id: string, map: MapFileData): Promise<UserMapMeta> {
  return updateUserMap(id, map as unknown as MapFullData);
}

export async function decodeMapCodeToMap(code: string): Promise<ParseResult> {
  const res = await decodeMapCode(code);
  return res.ok ? { ok: true, map: res.map as MapFileData } : { ok: false, error: res.error };
}

/** FNV-1a 32 位（与旧编辑器一致的 dirty 检测） */
export function hashText(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
}

export function mapHash(map: MapFileData | null): string {
  return map ? hashText(JSON.stringify(serialize(map))) : '';
}
