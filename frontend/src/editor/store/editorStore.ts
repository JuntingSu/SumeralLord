// 编辑器状态：可变地图文档 + 版本号，画布命令式重绘，面板按版本刷新。
// 触发器编辑状态由 trigger/workspace-store.ts 维护，这里只保留地图文档与画笔状态。
import { create } from 'zustand';
import { deleteTerrainRef, TERRAIN_SLOT_MAX, TERRAIN_SLOT_MIN } from '@dl/shared';
import type { AssetMeta, MapFileData, UserMapMeta } from '@dl/shared';
import { DEFAULT_BRUSH, TERRAIN_NONE, applyBrush, type BrushState } from '../core/brush';
import { TILE_OWNER } from '../core/constants';
import {
  addPlayer as mapAddPlayer,
  cloneMap,
  createDefaultMap,
  defaultAuthor,
  movePlayerSeat,
  randomId,
  removePlayer as mapRemovePlayer,
  resizeMap,
  serialize,
} from '../core/map';
import { createWork, mapHash, updateWork } from '../core/io';
import { blockingIssues } from '../core/validate';
import type { ViewState } from '../canvas/renderer';

export type Tool = 'paint' | 'pan' | 'script' | 'random';
export type StatusKind = 'ok' | 'error';
/** 右侧检查器页签（触发器编辑已迁到剧本模式） */
export type InspectorTab = 'map' | 'players' | 'terrains' | 'check';

export interface WorkState {
  id: string;
  hash: string;
  lastSyncedAt: number | null;
}

export interface EditorState {
  map: MapFileData | null;
  editorId: string;
  mapVersion: number;
  tool: Tool;
  brush: BrushState;
  view: ViewState;
  hover: number;
  lastPaintIndex: number;
  undoStack: MapFileData[];
  redoStack: MapFileData[];
  status: { text: string; kind: StatusKind; id: number };
  work: WorkState | null;
  /** 未保存到作品的地图：加载时的内容哈希，用于判断是否有未同步更改 */
  baselineHash: string;
  syncingWork: boolean;
  activeTab: InspectorTab;
  /** 地形槽位 → 素材元数据（名称/作者/缩略图）；缺失素材为空 */
  terrainMeta: Record<number, AssetMeta>;
  leftCollapsed: boolean;
  rightCollapsed: boolean;
  rightWidth: number;

  setStatus: (text: string, kind?: StatusKind) => void;
  bump: () => void;
  setMap: (map: MapFileData, id: string) => void;
  setTool: (tool: Tool) => void;
  setBrush: (partial: Partial<BrushState>) => void;
  setView: (partial: Partial<ViewState>) => void;
  setHover: (index: number) => void;
  setActiveTab: (tab: EditorState['activeTab']) => void;
  setLeftCollapsed: (v: boolean) => void;
  setRightCollapsed: (v: boolean) => void;
  setRightWidth: (v: number) => void;

  pushUndo: () => void;
  undo: () => void;
  redo: () => void;
  commit: (fn: (map: MapFileData) => void) => void;
  resize: (delta: { top?: number; bottom?: number; left?: number; right?: number }) => void;
  addPlayer: () => void;
  removePlayer: (seat: number) => void;
  moveSeat: (seat: number, target: number) => void;
  setTerrainMeta: (meta: Record<number, AssetMeta>) => void;
  addTerrain: (meta: AssetMeta) => boolean;
  removeTerrain: (slot: number) => { tiles: number; triggers: number } | null;

  paintStart: (index: number) => void;
  paintDrag: (index: number) => void;
  paintEnd: () => void;
  paintTap: (index: number) => void;

  attachWork: (meta: UserMapMeta, baseMap: MapFileData | null) => void;
  unlinkWork: () => void;
  syncWork: (manual?: boolean) => Promise<boolean>;
  saveAsWork: (username?: string | null) => Promise<boolean>;
  isWorkDirty: () => boolean;
}

const initialStatus = { text: '就绪', kind: 'ok' as StatusKind, id: 0 };

export const useEditorStore = create<EditorState>((set, get) => ({
  map: null,
  editorId: 'map_new',
  mapVersion: 0,
  tool: 'pan',
  brush: { ...DEFAULT_BRUSH },
  view: { zoom: 1, panX: 0, panY: 0 },
  hover: -1,
  lastPaintIndex: -1,
  undoStack: [],
  redoStack: [],
  status: initialStatus,
  work: null,
  baselineHash: '',
  syncingWork: false,
  activeTab: 'map',
  terrainMeta: {},
  leftCollapsed: false,
  rightCollapsed: false,
  rightWidth: 320,

  setStatus: (text, kind = 'ok') =>
    set((s) => ({ status: { text, kind, id: s.status.id + 1 } })),
  bump: () => set((s) => ({ mapVersion: s.mapVersion + 1 })),

  setMap: (map, id) =>
    set((s) => ({
      map,
      editorId: id,
      mapVersion: s.mapVersion + 1,
      undoStack: [],
      redoStack: [],
      hover: -1,
      lastPaintIndex: -1,
      terrainMeta: {},
      baselineHash: mapHash(map),
      // 自定义地形槽位属于上一张地图，换图后画笔回落到平原
      brush: { ...s.brush, terrain: 0 },
    })),

  setTool: (tool) => set((s) => ({ tool, mapVersion: s.mapVersion + 1 })),
  setBrush: (partial) =>
    set((s) => ({ brush: { ...s.brush, ...partial }, mapVersion: s.mapVersion + 1 })),
  setView: (partial) => set((s) => ({ view: { ...s.view, ...partial } })),
  setHover: (index) => set({ hover: index }),
  setActiveTab: (activeTab) => set({ activeTab }),
  setLeftCollapsed: (leftCollapsed) => set({ leftCollapsed }),
  setRightCollapsed: (rightCollapsed) => set({ rightCollapsed }),
  setRightWidth: (rightWidth) => set({ rightWidth }),

  pushUndo: () => {
    const { map } = get();
    if (!map) return;
    set((s) => {
      const undoStack = [...s.undoStack, cloneMap(map)];
      if (undoStack.length > 50) undoStack.shift();
      return { undoStack, redoStack: [] };
    });
  },
  undo: () => {
    const s = get();
    if (!s.map || !s.undoStack.length) return;
    const prev = s.undoStack[s.undoStack.length - 1];
    set({
      map: prev,
      undoStack: s.undoStack.slice(0, -1),
      redoStack: [...s.redoStack, cloneMap(s.map)],
      mapVersion: s.mapVersion + 1,
      hover: -1,
    });
  },
  redo: () => {
    const s = get();
    if (!s.map || !s.redoStack.length) return;
    const next = s.redoStack[s.redoStack.length - 1];
    set({
      map: next,
      redoStack: s.redoStack.slice(0, -1),
      undoStack: [...s.undoStack, cloneMap(s.map)],
      mapVersion: s.mapVersion + 1,
      hover: -1,
    });
  },
  commit: (fn) => {
    const s = get();
    if (!s.map) return;
    s.pushUndo();
    fn(s.map);
    set((cur) => ({ mapVersion: cur.mapVersion + 1 }));
  },
  resize: (delta) => {
    const s = get();
    if (!s.map) return;
    s.pushUndo();
    resizeMap(s.map, delta);
    set((cur) => ({ mapVersion: cur.mapVersion + 1 }));
  },
  addPlayer: () => {
    const s = get();
    if (!s.map) return;
    s.pushUndo();
    mapAddPlayer(s.map);
    set((cur) => ({ mapVersion: cur.mapVersion + 1 }));
  },
  removePlayer: (seat) => {
    const s = get();
    if (!s.map) return;
    s.pushUndo();
    mapRemovePlayer(s.map, seat);
    set((cur) => {
      let owner = cur.brush.owner;
      if (owner === seat) owner = TILE_OWNER.EMPTY;
      else if (owner > seat && owner <= 127) owner -= 1;
      return {
        mapVersion: cur.mapVersion + 1,
        brush: { ...cur.brush, owner },
      };
    });
  },
  moveSeat: (seat, target) => {
    const s = get();
    if (!s.map) return;
    movePlayerSeat(s.map, seat, target);
    set((cur) => {
      const n = Math.max(1, Math.min(cur.map?.player_list.length ?? target, target));
      let owner = cur.brush.owner;
      if (owner >= 1 && owner <= 127 && seat !== n) {
        if (owner === seat) owner = n;
        else if (seat < n && owner > seat && owner <= n) owner -= 1;
        else if (seat > n && owner < seat && owner >= n) owner += 1;
      }
      return {
        mapVersion: cur.mapVersion + 1,
        brush: owner === cur.brush.owner ? cur.brush : { ...cur.brush, owner },
      };
    });
  },

  setTerrainMeta: (terrainMeta) =>
    set((s) => ({ terrainMeta, mapVersion: s.mapVersion + 1 })),

  addTerrain: (meta) => {
    const s = get();
    if (!s.map) return false;
    const refs = s.map.terrain_refs ?? [];
    if (refs.some((ref) => ref.asset_id === meta.id)) return false;
    const slot = refs.length > 0 ? Math.max(...refs.map((ref) => ref.slot)) + 1 : TERRAIN_SLOT_MIN;
    if (slot > TERRAIN_SLOT_MAX) return false;
    s.pushUndo();
    s.map.terrain_refs = [...refs, { slot, asset_id: meta.id, version: meta.version }];
    set((cur) => ({
      mapVersion: cur.mapVersion + 1,
      terrainMeta: { ...cur.terrainMeta, [slot]: meta },
    }));
    return true;
  },

  removeTerrain: (slot) => {
    const s = get();
    if (!s.map) return null;
    s.pushUndo();
    const usage = deleteTerrainRef(s.map, slot);
    const nextMeta: Record<number, AssetMeta> = {};
    for (const [key, meta] of Object.entries(s.terrainMeta)) {
      const n = Number(key);
      if (n === slot) continue;
      nextMeta[n > slot ? n - 1 : n] = meta;
    }
    set((cur) => {
      let terrain = cur.brush.terrain;
      if (terrain === slot) terrain = TERRAIN_NONE;
      else if (terrain > slot) terrain -= 1;
      return {
        mapVersion: cur.mapVersion + 1,
        terrainMeta: nextMeta,
        brush: { ...cur.brush, terrain },
      };
    });
    return usage;
  },

  paintStart: (index) => {
    const s = get();
    if (!s.map || index < 0) return;
    s.pushUndo();
    applyBrush(s.map, index, s.brush);
    set((cur) => ({ lastPaintIndex: index, mapVersion: cur.mapVersion + 1 }));
  },
  paintDrag: (index) => {
    const s = get();
    if (!s.map || index < 0 || index === s.lastPaintIndex) return;
    applyBrush(s.map, index, s.brush);
    set((cur) => ({ lastPaintIndex: index, mapVersion: cur.mapVersion + 1 }));
  },
  paintEnd: () => set({ lastPaintIndex: -1 }),
  paintTap: (index) => {
    const s = get();
    if (!s.map || index < 0) return;
    s.pushUndo();
    applyBrush(s.map, index, s.brush);
    set((cur) => ({ mapVersion: cur.mapVersion + 1 }));
  },

  attachWork: (meta, baseMap) => {
    const s = get();
    const hash = baseMap ? mapHash(baseMap) : mapHash(s.map);
    set({ work: { id: meta.id, hash, lastSyncedAt: meta.updatedAt || Date.now() } });
  },
  unlinkWork: () => set({ work: null }),
  syncWork: async (manual = false) => {
    const s = get();
    if (!s.work || !s.map || s.syncingWork) return false;
    const dirty = mapHash(s.map) !== s.work.hash;
    if (!manual && !dirty) return true;
    const errors = blockingIssues(s.map);
    if (errors.length) {
      if (manual) s.setStatus(`校验未通过（${errors.length} 处错误），请先修复`, 'error');
      return false;
    }
    set({ syncingWork: true });
    const hash = mapHash(s.map);
    try {
      const meta = await updateWork(s.work.id, serialize(s.map));
      if (meta.author) s.map.author = meta.author;
      set({
        work: { id: s.work.id, hash, lastSyncedAt: meta.updatedAt || Date.now() },
        syncingWork: false,
        mapVersion: get().mapVersion + 1,
      });
      if (manual) s.setStatus('已同步到我的作品');
      return true;
    } catch (err) {
      set({ syncingWork: false });
      s.setStatus(`同步失败：${err instanceof Error ? err.message : String(err)}`, 'error');
      return false;
    }
  },
  saveAsWork: async (username) => {
    const s = get();
    if (!s.map) {
      s.setStatus('没有地图可保存', 'error');
      return false;
    }
    if (s.map.player_num < 1) {
      s.setStatus('地图没有势力，无法保存', 'error');
      return false;
    }
    if (s.work) return s.syncWork(true);
    const errors = blockingIssues(s.map);
    if (errors.length) {
      s.setStatus(`校验未通过（${errors.length} 处错误），请先修复`, 'error');
      return false;
    }
    s.setStatus('保存到我的作品…');
    try {
      s.map.author = defaultAuthor(username);
      const meta = await createWork(serialize(s.map));
      s.attachWork(meta, null);
      s.setStatus(`已保存为我的作品「${meta.title}」`);
      return true;
    } catch (err) {
      s.setStatus(`保存失败：${err instanceof Error ? err.message : String(err)}`, 'error');
      return false;
    }
  },
  isWorkDirty: () => {
    const s = get();
    if (!s.map) return false;
    const hash = mapHash(s.map);
    return s.work ? hash !== s.work.hash : hash !== s.baselineHash;
  },
}));

/** 新建空地图（供页面启动兜底） */
export function createFallbackMap(author?: string | null): MapFileData {
  const map = createDefaultMap(7, 10, 2);
  map.author = author || 'Unknown';
  return map;
}

export function newMapId(): string {
  return randomId();
}
