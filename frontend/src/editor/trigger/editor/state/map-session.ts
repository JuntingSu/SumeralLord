// 地图触发器会话：列表/文件夹/编辑身份/提交；编辑器文档由宿主 reducer 持有。
import { create } from 'zustand';
import type {
  MacroDef,
  MapFileData,
  TriggerDefV4,
  TriggerEntryV4,
  TriggerMacroDef,
} from '@dl/shared';
import { isTriggerMacroInstance, walkComponent } from '@dl/shared';
import { useEditorStore } from '../../../store/editorStore';
import { createTriggerFolders } from '../../model/folders';
import { buildEditorMapView } from '../model/map-view';
import { fromTriggerDef } from '../model/from-shared';
import { fromComboInstance } from '../model/combo-instance';
import { effectNodes, walkNode } from '../model/nodes';
import {
  createAllocator,
  emptyDoc,
  type EditorDoc,
  type EditorNode,
  type TriggerMeta,
  type UidAllocator,
} from '../model/types';

export interface EditingTrigger {
  id: string;
  isNew?: boolean;
  /** 组合宏实例：编辑区换成组合参数 / slot 表单 */
  kind?: 'trigger' | 'combo';
  priority: number;
  folderId?: string | null;
}

export interface ContextMenuState {
  x: number;
  y: number;
  triggerId: string;
}

interface FolderModel {
  id: string;
  name: string;
  collapsed: boolean;
  parentId: string | null;
}

export interface MapSessionState {
  version: number;
  folderMapId: string | null;
  folders: FolderModel[];
  folderTriggers: Record<string, string[]>;
  editing: EditingTrigger | null;
  doc: EditorDoc | null;
  meta: TriggerMeta | null;
  ids: UidAllocator | null;
  /** 组合实例编辑时的宏定义（缺失为 null，宿主显示错误） */
  comboMacro: TriggerMacroDef | null;
  hint: string;
  hintError: boolean;
  ctxMenu: ContextMenuState | null;
  setHint: (text: string, isError?: boolean) => void;
  setCtxMenu: (menu: ContextMenuState | null) => void;
  initForMap: () => void;
  startNewTrigger: (folderId?: string | null, idOverride?: string) => void;
  startEditTrigger: (id: string) => void;
  /** 导入组合宏：写入触发器条目 + 嵌入宏定义 + 挂到文件夹 */
  importCombo: (input: {
    id: string;
    macro: TriggerMacroDef;
    folderId?: string | null;
    dependencies?: MacroDef[];
  }) => boolean;
  cancelEdit: () => void;
  commitTrigger: (def: TriggerEntryV4, meta: TriggerMeta, macros: MacroDef[]) => void;
  deleteTrigger: (id: string) => void;
  renameTrigger: (oldId: string, newId: string) => boolean;
  setPriority: (id: string, priority: number) => void;
  updateMeta: (patch: Partial<TriggerMeta>) => void;
  addFolder: (parentId?: string | null) => void;
  deleteFolder: (folderId: string) => void;
  renameFolder: (folderId: string, name: string) => void;
  toggleFolder: (folderId: string) => void;
  moveTriggerToFolder: (triggerId: string, folderId: string) => void;
  moveTriggerToTrigger: (
    triggerId: string,
    targetFolderId: string,
    targetId: string,
    before: boolean,
  ) => void;
  beginPickTile: () => Promise<number | null>;
  handleBoardClick: (tile: number) => void;
  cancelPick: () => void;
}

function currentMap(): MapFileData | null {
  return useEditorStore.getState().map;
}

const folders = createTriggerFolders({
  getState: () => useMapTriggerSession.getState(),
  getMap: () => useEditorStore.getState().map,
  getMapId: () => useEditorStore.getState().editorId,
});

function bump(): void {
  const state = useMapTriggerSession.getState();
  useMapTriggerSession.setState({
    folders: [...state.folders],
    folderTriggers: { ...state.folderTriggers },
    version: state.version + 1,
  });
}

function seedCidsFromTrigger(trigger: TriggerDefV4): Set<string> {
  const cids = new Set<string>();
  const add = (node: TriggerDefV4['when']): void => {
    walkComponent(node, '', (component) => {
      if (component.cid) cids.add(component.cid);
    });
  };
  add(trigger.when);
  trigger.effects.forEach(add);
  for (const entry of trigger.components ?? []) {
    cids.add(entry.cid);
    add(entry.node);
  }
  return cids;
}

function renameRefsInNode(node: EditorNode, oldId: string, newId: string): void {
  walkNode(node, (current) => {
    if (current.kind === 'macro') return;
    if (current.op === 'trigger_fired') {
      const ref = current.params.trigger_id;
      if (ref?.kind === 'literal' && ref.value === oldId) ref.value = newId;
    }
    if (current.op === 'state_assert') {
      const path = current.params.path;
      if (path?.kind === 'literal' && typeof path.value === 'string') {
        path.value = path.value.replaceAll(`firedCounts.${oldId}`, `firedCounts.${newId}`);
      }
    }
  });
}

function renameRefsInDoc(doc: EditorDoc, oldId: string, newId: string): void {
  if (doc.condition) renameRefsInNode(doc.condition, oldId, newId);
  effectNodes(doc).forEach((node) => renameRefsInNode(node, oldId, newId));
  doc.free.forEach((node) => renameRefsInNode(node, oldId, newId));
  doc.values.forEach((node) => renameRefsInNode(node, oldId, newId));
}

function renameRefsInTrigger(trigger: TriggerDefV4, oldId: string, newId: string): void {
  const rename = (node: TriggerDefV4['when']): void => {
    walkComponent(node, '', (component) => {
      if (component.op === 'trigger_fired') {
        const ref = component.params.trigger_id;
        if (ref?.kind === 'literal' && typeof ref.value === 'string') {
          if (ref.value === oldId) ref.value = newId;
          else if (ref.value.startsWith(`${oldId}/`)) ref.value = `${newId}/${ref.value.slice(oldId.length + 1)}`;
        }
      }
      if (component.op === 'state_assert' || component.op === 'state_value') {
        const param = component.params.path;
        if (param?.kind === 'literal' && typeof param.value === 'string') {
          param.value = param.value.replaceAll(`firedCounts.${oldId}`, `firedCounts.${newId}`);
        }
        const args = component.params.args;
        if (args?.kind === 'args') {
          const ref = args.fields.trigger;
          if (ref?.kind === 'literal' && typeof ref.value === 'string') {
            if (ref.value === oldId) ref.value = newId;
            else if (ref.value.startsWith(`${oldId}/`)) ref.value = `${newId}/${ref.value.slice(oldId.length + 1)}`;
          }
        }
      }
    });
  };
  rename(trigger.when);
  trigger.effects.forEach(rename);
  trigger.components?.forEach((entry) => rename(entry.node));
}

function renameRefsInEntry(entry: TriggerEntryV4, oldId: string, newId: string): void {
  if (isTriggerMacroInstance(entry)) return;
  renameRefsInTrigger(entry, oldId, newId);
}

function deleteFolderModel(folderId: string): void {
  const state = useMapTriggerSession.getState();
  const folder = state.folders.find((entry) => entry.id === folderId);
  if (!folder) return;
  const parentId = folder.parentId ?? null;
  for (const child of state.folders) {
    if (child.parentId === folderId) child.parentId = parentId;
  }
  const moved = state.folderTriggers[folderId] ?? [];
  const nextFolders = state.folders.filter((entry) => entry.id !== folderId);
  const nextTriggers = { ...state.folderTriggers };
  delete nextTriggers[folderId];
  const target = nextFolders.find((entry) => !entry.parentId) ?? nextFolders[0];
  if (target) (nextTriggers[target.id] ??= []).push(...moved);
  useMapTriggerSession.setState({ folders: nextFolders, folderTriggers: nextTriggers });
}

function moveTriggerToTriggerModel(
  triggerId: string,
  targetFolderId: string,
  targetId: string,
  before: boolean,
): void {
  folders.assignTriggerToFolder(triggerId, targetFolderId);
  const state = useMapTriggerSession.getState();
  const list = (state.folderTriggers[targetFolderId] ?? []).filter((id) => id !== triggerId);
  const index = list.indexOf(targetId);
  if (index < 0) list.push(triggerId);
  else list.splice(before ? index : index + 1, 0, triggerId);
  state.folderTriggers[targetFolderId] = list;
}

let pickResolver: ((tile: number | null) => void) | null = null;

export const useMapTriggerSession = create<MapSessionState>((set, get) => ({
  version: 0,
  folderMapId: null,
  folders: [],
  folderTriggers: {},
  editing: null,
  doc: null,
  meta: null,
  ids: null,
  comboMacro: null,
  hint: '',
  hintError: false,
  ctxMenu: null,

  setHint: (text, isError = false) => set({ hint: text, hintError: isError }),
  setCtxMenu: (ctxMenu) => set({ ctxMenu }),

  initForMap: () => {
    const map = currentMap();
    if (!map) return;
    const editorId = useEditorStore.getState().editorId;
    const state = get();
    if (state.folderMapId === editorId && state.folders.length > 0) return;
    const valid = new Set((map.triggers ?? []).map((trigger) => trigger.id));
    set({
      folderMapId: editorId,
      editing: null,
      doc: null,
      meta: null,
      ids: null,
      comboMacro: null,
      hint: '',
    });
    folders.loadFolderMeta(map, valid);
    folders.sanitizeFolders(valid);
    folders.syncEditorMetaToMap();
    bump();
  },

  startNewTrigger: (folderId, idOverride) => {
    const map = currentMap();
    if (!map) {
      get().setHint('没有地图，无法创建触发器', true);
      return;
    }
    const used = new Set((map.triggers ?? []).map((trigger) => trigger.id));
    let id = idOverride ?? '';
    if (!id) {
      let n = (map.triggers ?? []).length + 1;
      do {
        id = `trigger_${String(n).padStart(3, '0')}`;
        n += 1;
      } while (used.has(id));
    }
    if (used.has(id)) {
      get().setHint(`触发器 id「${id}」已存在`, true);
      return;
    }
    const ids = createAllocator();
    const doc = emptyDoc();
    doc.macros = map.macros ?? [];
    const meta: TriggerMeta = {
      id,
      priority: (map.triggers ?? []).length,
      once: true,
      repeatable: false,
      delay: null,
      isNew: true,
    };
    const target = folderId || folders.defaultTargetFolder() || get().folders[0]?.id || null;
    if (target) folders.assignTriggerToFolder(id, target);
    set({
      editing: { id, isNew: true, priority: meta.priority, folderId: target },
      doc,
      meta,
      ids,
      comboMacro: null,
      hint: `正在编辑「${id}」`,
      hintError: false,
      ctxMenu: null,
    });
    bump();
    useEditorStore.getState().setTool('script');
  },

  startEditTrigger: (id) => {
    const map = currentMap();
    if (!map) return;
    const source = (map.triggers ?? []).find((trigger) => trigger.id === id);
    if (!source) return;
    const folder = folders.folderOfTrigger(id);
    if (isTriggerMacroInstance(source)) {
      const macro = (map.macros ?? []).find(
        (entry) => entry.id === source.macroId && entry.version === source.version,
      );
      const ids = createAllocator();
      const macroDef = macro && macro.kind === 'trigger' ? macro : null;
      const doc = macroDef
        ? fromComboInstance(source, macroDef, ids, map.macros ?? [])
        : emptyDoc();
      set({
        editing: { id, isNew: false, kind: 'combo', priority: 0, folderId: folder?.id ?? null },
        doc,
        meta: { id, priority: 0, once: false, repeatable: false, isNew: false },
        ids,
        comboMacro: macroDef,
        hint: macroDef ? `正在编辑组合「${id}」` : `缺少组合宏 ${source.macroId}@${source.version}`,
        hintError: !macroDef,
        ctxMenu: null,
      });
      useEditorStore.getState().setTool('script');
      return;
    }
    const ids = createAllocator(seedCidsFromTrigger(source));
    const doc = fromTriggerDef(source, ids, map.macros ?? []);
    const meta: TriggerMeta = {
      id,
      priority: source.priority ?? 0,
      once: source.once === true,
      repeatable: source.repeatable === true,
      ...(source.delay ? { delay: { ...source.delay } } : {}),
      isNew: false,
    };
    set({
      editing: { id, isNew: false, kind: 'trigger', priority: meta.priority, folderId: folder?.id ?? null },
      doc,
      meta,
      ids,
      comboMacro: null,
      hint: `正在编辑「${id}」`,
      hintError: false,
      ctxMenu: null,
    });
    useEditorStore.getState().setTool('script');
  },

  importCombo: ({ id, macro, folderId, dependencies = [] }) => {
    const map = currentMap();
    if (!map) {
      get().setHint('没有地图，无法导入组合宏', true);
      return false;
    }
    const trimmed = id.trim();
    if (!trimmed || trimmed.length > 64 || trimmed === 'any' || trimmed.includes('/')) {
      get().setHint("组合 id 不能为空、不能超过 64 字符、不能为 any 或包含 '/'", true);
      return false;
    }
    if ((map.triggers ?? []).some((entry) => entry.id === trimmed)) {
      get().setHint(`触发器「${trimmed}」已存在`, true);
      return false;
    }
    useEditorStore.getState().commit((current) => {
      current.triggers = Array.isArray(current.triggers) ? current.triggers.slice() : [];
      current.triggers.push({
        kind: 'triggerMacro',
        id: trimmed,
        macroId: macro.id,
        version: macro.version,
        params: {},
      });
      current.trigger_schema_version = 5;
      const merged = [...(current.macros ?? [])];
      for (const entry of [...dependencies, macro]) {
        const key = `${entry.id}@${entry.version}`;
        const at = merged.findIndex((item) => `${item.id}@${item.version}` === key);
        if (at >= 0) merged[at] = entry;
        else merged.push(entry);
      }
      current.macros = merged;
      folders.orderMapTriggers(current);
    });
    const target = folderId || folders.defaultTargetFolder() || get().folders[0]?.id || null;
    if (target) folders.assignTriggerToFolder(trimmed, target);
    folders.syncEditorMetaToMap();
    bump();
    get().startEditTrigger(trimmed);
    useEditorStore.getState().setStatus(`已导入组合「${macro.display.label}」`);
    return true;
  },

  cancelEdit: () => {
    set({
      editing: null,
      doc: null,
      meta: null,
      ids: null,
      comboMacro: null,
      hint: '',
      hintError: false,
      ctxMenu: null,
    });
    useEditorStore.getState().setTool('paint');
  },

  commitTrigger: (def, _meta, macros) => {
    const editing = get().editing;
    if (!editing) return;
    const map = currentMap();
    try {
      if (!map) throw new Error('没有地图');
      useEditorStore.getState().commit((current) => {
        current.triggers = Array.isArray(current.triggers) ? current.triggers.slice() : [];
        const index = current.triggers.findIndex((trigger) => trigger.id === editing.id);
        if (index >= 0) current.triggers[index] = def;
        else current.triggers.push(def);
        current.trigger_schema_version = current.triggers.some(
          (entry) => isTriggerMacroInstance(entry),
        )
          ? 5
          : 4;
        const merged = [...(current.macros ?? [])];
        for (const macro of macros) {
          const key = `${macro.id}@${macro.version}`;
          const at = merged.findIndex((entry) => `${entry.id}@${entry.version}` === key);
          if (at >= 0) merged[at] = macro;
          else merged.push(macro);
        }
        if (merged.length > 0) current.macros = merged;
        folders.orderMapTriggers(current);
      });
      if (editing.isNew) {
        const folderId = editing.folderId || folders.defaultTargetFolder();
        if (folderId) folders.assignTriggerToFolder(editing.id, folderId);
      }
      folders.syncEditorMetaToMap();
      set({
        editing: null,
        doc: null,
        meta: null,
        ids: null,
        comboMacro: null,
        hint: `已提交触发器「${editing.id}」`,
        hintError: false,
      });
      bump();
      useEditorStore.getState().setStatus(`已提交触发器「${editing.id}」`);
      useEditorStore.getState().setTool('paint');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      set({ hint: message, hintError: true });
      useEditorStore.getState().setStatus(message, 'error');
    }
  },

  deleteTrigger: (id) => {
    useEditorStore.getState().commit((map) => {
      map.triggers = (map.triggers ?? []).filter((trigger) => trigger.id !== id);
    });
    folders.removeTriggerFromFolders(id);
    folders.syncEditorMetaToMap();
    const state = get();
    set({
      ...(state.editing?.id === id
        ? { editing: null, doc: null, meta: null, ids: null, comboMacro: null, hint: '' }
        : { hint: `已删除触发器「${id}」` }),
      hintError: false,
    });
    bump();
  },

  renameTrigger: (oldId, newId) => {
    const map = currentMap();
    const id = newId.trim();
    if (!map || !id || id.length > 64 || id === 'any') {
      get().setHint('触发器 id 不能为空、不能超过 64 字符、不能为 any', true);
      return false;
    }
    if (id !== oldId && (map.triggers ?? []).some((trigger) => trigger.id === id)) {
      get().setHint(`触发器「${id}」已存在`, true);
      return false;
    }
    useEditorStore.getState().commit((current) => {
      for (const trigger of current.triggers ?? []) renameRefsInEntry(trigger, oldId, id);
      const target = (current.triggers ?? []).find((trigger) => trigger.id === oldId);
      if (target) target.id = id;
    });
    const state = get();
    if (state.doc && state.editing?.id === oldId) renameRefsInDoc(state.doc, oldId, id);
    if (state.meta && state.meta.id === oldId) set({ meta: { ...state.meta, id } });
    folders.renameTriggerInFolders(oldId, id);
    folders.syncEditorMetaToMap();
    set({
      ...(state.editing?.id === oldId ? { editing: { ...state.editing, id } } : {}),
      hint: `已改名为「${id}」`,
      hintError: false,
    });
    bump();
    return true;
  },

  setPriority: (id, priority) => {
    const state = get();
    if (state.editing?.id === id && state.meta) {
      set({
        meta: { ...state.meta, priority },
        editing: { ...state.editing, priority },
      });
      return;
    }
    useEditorStore.getState().commit((map) => {
      const target = (map.triggers ?? []).find((trigger) => trigger.id === id);
      if (target && !isTriggerMacroInstance(target)) target.priority = priority;
    });
  },

  updateMeta: (patch) => {
    const state = get();
    if (!state.meta) return;
    set({
      meta: { ...state.meta, ...patch },
      ...(state.editing && patch.priority !== undefined
        ? { editing: { ...state.editing, priority: patch.priority } }
        : {}),
    });
  },

  addFolder: (parentId) => {
    folders.createFolder(parentId ?? null);
    folders.syncEditorMetaToMap();
    bump();
  },
  deleteFolder: (folderId) => {
    const state = get();
    if (state.folders.length <= 1) {
      get().setHint('至少保留一个触发器文件夹', true);
      return;
    }
    deleteFolderModel(folderId);
    useEditorStore.getState().commit((map) => folders.orderMapTriggers(map));
    folders.syncEditorMetaToMap();
    set({ hint: '已删除文件夹', hintError: false });
    bump();
  },
  renameFolder: (folderId, name) => {
    const folder = get().folders.find((entry) => entry.id === folderId);
    if (!folder) return;
    const trimmed = name.trim();
    if (trimmed) folder.name = trimmed;
    folders.syncEditorMetaToMap();
    bump();
  },
  toggleFolder: (folderId) => {
    const folder = get().folders.find((entry) => entry.id === folderId);
    if (!folder) return;
    folder.collapsed = !folder.collapsed;
    bump();
  },
  moveTriggerToFolder: (triggerId, folderId) => {
    folders.assignTriggerToFolder(triggerId, folderId);
    useEditorStore.getState().commit((map) => folders.orderMapTriggers(map));
    folders.syncEditorMetaToMap();
    bump();
  },
  moveTriggerToTrigger: (triggerId, targetFolderId, targetId, before) => {
    moveTriggerToTriggerModel(triggerId, targetFolderId, targetId, before);
    useEditorStore.getState().commit((map) => folders.orderMapTriggers(map));
    folders.syncEditorMetaToMap();
    bump();
  },

  beginPickTile: () => {
    pickResolver?.(null);
    useEditorStore.getState().setTool('script');
    set({ hint: '点击棋盘选择地块，Esc 取消', hintError: false });
    return new Promise<number | null>((resolve) => {
      pickResolver = resolve;
    });
  },
  handleBoardClick: (tile) => {
    const resolve = pickResolver;
    pickResolver = null;
    if (!resolve) return;
    set({ hint: '' });
    resolve(tile);
  },
  cancelPick: () => {
    pickResolver?.(null);
    pickResolver = null;
    set({ hint: '' });
  },
}));

/** 未保存草稿的地图视图（触发器列表合并 + 当前触发器的值域）。 */
export function mapViewFor(map: MapFileData, def?: TriggerDefV4) {
  return buildEditorMapView(map, def);
}
