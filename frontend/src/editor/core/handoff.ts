// 编辑器 ↔ PVE 的房间交接：sessionStorage key 与旧编辑器保持一致。
import type { MapFileData } from '@dl/shared';
import { serialize } from './map';

export const PVE_MAP_KEY = 'dl_pve_map_v1';
export const PVE_TEST_MODE_KEY = 'dl_pve_test_mode';
export const PVE_TEST_ORIGIN_KEY = 'dl_pve_test_origin';
export const PVE_WORK_KEY = 'dl_pve_work_v1';
export const EDITOR_RETURN_KEY = 'dl_editor_map_v1';
/** 新编辑器专用：PVE 测试返回目标；旧编辑器不会写该 key */
export const PVE_TEST_ROUTE_KEY = 'dl_pve_test_route';
/** 地图编辑器 → 地形只读页的返回快照（含未保存修改） */
export const EDITOR_SNAPSHOT_KEY = 'dl_editor_snapshot_v1';

export interface EditorSnapshot {
  map: MapFileData;
  workId: string | null;
  workHash: string;
  /** 新页签为 map/players/terrains/check；兼容旧快照的 info/triggers */
  activeTab: 'map' | 'players' | 'terrains' | 'check' | 'info' | 'triggers';
  view: { zoom: number; panX: number; panY: number };
  dirty: boolean;
}

export function stashEditorSnapshot(snapshot: EditorSnapshot): void {
  sessionStorage.setItem(EDITOR_SNAPSHOT_KEY, JSON.stringify(snapshot));
}

/** 读取并清空返回快照（一次性） */
export function consumeEditorSnapshot(): EditorSnapshot | null {
  const raw = sessionStorage.getItem(EDITOR_SNAPSHOT_KEY);
  if (!raw) return null;
  sessionStorage.removeItem(EDITOR_SNAPSHOT_KEY);
  try {
    const parsed = JSON.parse(raw) as EditorSnapshot;
    if (parsed && parsed.map && typeof parsed.map === 'object') return parsed;
    return null;
  } catch {
    return null;
  }
}

export interface ReturnPayload {
  id?: string;
  map: MapFileData;
}

export function writePveHandoff(
  map: MapFileData,
  id: string,
  workId: string | null,
  test: boolean,
): void {
  sessionStorage.removeItem(EDITOR_RETURN_KEY);
  sessionStorage.setItem(PVE_MAP_KEY, JSON.stringify({ source: 'mapeditor', id, map: serialize(map) }));
  if (test) {
    sessionStorage.setItem(PVE_TEST_MODE_KEY, '1');
    sessionStorage.setItem(PVE_TEST_ORIGIN_KEY, id);
    sessionStorage.setItem(PVE_TEST_ROUTE_KEY, '/mapeditor');
    if (workId) sessionStorage.setItem(PVE_WORK_KEY, workId);
    else sessionStorage.removeItem(PVE_WORK_KEY);
  } else {
    sessionStorage.removeItem(PVE_TEST_MODE_KEY);
    sessionStorage.removeItem(PVE_TEST_ORIGIN_KEY);
    sessionStorage.removeItem(PVE_TEST_ROUTE_KEY);
    sessionStorage.removeItem(PVE_WORK_KEY);
  }
}

/** 读取并清空 PVE → 编辑器的回传地图 */
export function consumeEditorReturn(): ReturnPayload | null {
  const raw = sessionStorage.getItem(EDITOR_RETURN_KEY);
  if (!raw) return null;
  sessionStorage.removeItem(EDITOR_RETURN_KEY);
  try {
    const parsed = JSON.parse(raw) as ReturnPayload | MapFileData;
    if (parsed && typeof parsed === 'object' && 'map' in parsed) {
      return parsed as ReturnPayload;
    }
    return { map: parsed as MapFileData };
  } catch {
    return null;
  }
}
