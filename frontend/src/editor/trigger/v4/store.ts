// P5 v4 触发器编辑器 store：草稿模型 + shared 校验；保留旧管理面板使用的门面字段。
import { create } from 'zustand';
import type {
  ComponentFamily,
  ComponentNode,
  DefaultContext,
  MacroDef,
  MapFileData,
  MapView,
  TriggerDefV4,
  ValueLibraryEntry,
} from '@dl/shared';
import { getComponent, parseGenericTypeId, paramSelectedType, typeDefault, walkComponent } from '@dl/shared';
import { useEditorStore } from '../../store/editorStore';
import { createTriggerFolders } from '../model/folders';
import { buildEditorMapView } from '../model/map-context';
import { createMacroDraft } from '../model/macro-draft';
import {
  cloneDraft,
  createDraftDefault,
  defOfDraft,
  fromTriggerDef,
  isDraftMacro,
  toTriggerDef,
  walkDraft,
  type DraftComponent,
  type DraftIds,
  type DraftParam,
  type DraftTrigger,
} from '../model/draft';
import {
  attachRef,
  createDraftTrigger,
  createFreeValue,
  importLibraryEntry,
  insertSlotChild,
  removeSlotChild,
  setParamValue,
  submitDraftTrigger,
  type DraftSessionContext,
} from '../model/store-core';

export interface EditingTrigger {
  id: string;
  isNew?: boolean;
  priority: number;
  onceMode: 'once' | 'repeat';
  delay: { amount: number; unit: 'intent' | 'turn' | 'round' } | null;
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

let uidSeq = 1;
let cidSeq = 1;
const usedCids = new Set<string>();

const ids: DraftIds = {
  nextUid: () => uidSeq++,
  nextCid: () => {
    let cid = '';
    do {
      cid = `c${cidSeq++}`;
    } while (usedCids.has(cid));
    usedCids.add(cid);
    return cid;
  },
};

function resetIds(seed?: TriggerDefV4): void {
  uidSeq = 1;
  cidSeq = 1;
  usedCids.clear();
  if (!seed) return;
  const add = (node: ComponentNode): void => {
    walkComponent(node, '', (component) => {
      if (component.cid) usedCids.add(component.cid);
    });
  };
  add(seed.when);
  for (const effect of seed.effects) add(effect);
  for (const entry of seed.components ?? []) {
    usedCids.add(entry.cid);
    add(entry.node);
  }
}

function currentMap(): MapFileData | null {
  return useEditorStore.getState().map;
}

function sessionContext(draft: DraftTrigger): DraftSessionContext {
  const map = currentMap();
  if (!map) throw new Error('没有地图');
  const def = toTriggerDef(draft);
  const mapView = buildEditorMapView(map, def);
  const triggerIds = [
    ...new Set([...(map.triggers ?? []).map((trigger) => trigger.id), draft.id]),
  ];
  return {
    ids,
    defaults: { map: mapView, context: 'map', generateId: (kind) => `${kind}_1` },
    mapView,
    triggerIds,
    textIds: mapView.texts().map((option) => String(option.value)),
    varIds: mapView.vars().map((option) => String(option.value)),
    macros: map.macros ?? [],
  };
}

function defaultsForMap(mapView: MapView): DefaultContext {
  return { map: mapView, context: 'map', generateId: (kind) => `${kind}_1` };
}

const folders = createTriggerFolders({
  getState: () => useTriggerWorkspace.getState(),
  getMap: () => useEditorStore.getState().map,
  getMapId: () => useEditorStore.getState().editorId,
});

function deleteFolderModel(folderId: string): void {
  const state = useTriggerWorkspace.getState();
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
  useTriggerWorkspace.setState({ folders: nextFolders, folderTriggers: nextTriggers });
}

function moveTriggerToTriggerModel(
  triggerId: string,
  targetFolderId: string,
  targetId: string,
  before: boolean,
): void {
  folders.assignTriggerToFolder(triggerId, targetFolderId);
  const state = useTriggerWorkspace.getState();
  const list = (state.folderTriggers[targetFolderId] ?? []).filter((id) => id !== triggerId);
  const index = list.indexOf(targetId);
  if (index < 0) list.push(triggerId);
  else list.splice(before ? index : index + 1, 0, triggerId);
  state.folderTriggers[targetFolderId] = list;
}

function bumpFolders(): void {
  const state = useTriggerWorkspace.getState();
  useTriggerWorkspace.setState({
    folders: [...state.folders],
    folderTriggers: { ...state.folderTriggers },
    version: state.version + 1,
  });
}

function renameRefsInNode(node: DraftComponent, oldId: string, newId: string): void {
  walkDraft(node, (current) => {
    if (isDraftMacro(current)) return;
    if (current.op === 'trigger_fired') {
      const ref = current.params.trigger_id;
      if (ref?.kind === 'literal' && ref.value === oldId) ref.value = newId;
    }
    if (current.op === 'state_assert') {
      const path = current.params.path;
      if (path?.kind === 'literal' && typeof path.value === 'string') {
        path.value = path.value.replaceAll(
          `firedCounts.${oldId}`,
          `firedCounts.${newId}`,
        );
      }
    }
  });
}

export interface TriggerWorkspaceState {
  version: number;
  folderMapId: string | null;
  folders: FolderModel[];
  folderTriggers: Record<string, string[]>;
  editing: EditingTrigger | null;
  trigger: DraftTrigger | null;
  mapView: MapView | null;
  hint: string;
  hintError: boolean;
  errorUid: number | null;
  ctxMenu: ContextMenuState | null;
  pick: null;
  setHint: (text: string, isError?: boolean) => void;
  setCtxMenu: (menu: ContextMenuState | null) => void;
  handleBoardClick: (tile: number) => void;
  initForMap: () => void;
  startNewTrigger: (folderId?: string | null, idOverride?: string) => void;
  startEditTrigger: (id: string) => void;
  cancelEdit: () => void;
  submit: () => boolean;
  deleteTrigger: (id: string) => void;
  renameTrigger: (oldId: string, newId: string) => boolean;
  setPriority: (id: string, priority: number) => void;
  setOnceMode: (mode: 'once' | 'repeat') => void;
  setDelay: (delay: EditingTrigger['delay']) => void;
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
  addEffect: (op: string) => void;
  addMacroEffect: (macro: MacroDef) => void;
  addSlotChild: (parentUid: number, slot: string, op: string) => void;
  addMacroSlotChild: (parentUid: number, slot: string, macro: MacroDef) => void;
  removeNode: (uid: number) => void;
  moveEffect: (index: number, delta: number) => void;
  updateParam: (uid: number, key: string, value: DraftParam) => void;
  setPatchField: (uid: number, key: string, field: string, value: DraftParam) => void;
  attachRefTo: (uid: number, key: string, cid: string) => void;
  replaceWithValue: (uid: number, key: string, op: string) => void;
  replacePatchWithValue: (uid: number, key: string, op: string) => void;
  replaceArgWithValue: (uid: number, arg: string, op: string) => void;
  toLiteral: (uid: number, key: string) => void;
  setListFromArg: (uid: number, arg: string | null) => void;
  addFreeValue: (op: string) => void;
  removeFreeValue: (uid: number) => void;
  importLibrary: (entry: ValueLibraryEntry) => void;
  copyNode: (uid: number) => void;
}

function refresh(): void {
  const state = useTriggerWorkspace.getState();
  const map = currentMap();
  const trigger = state.trigger;
  useTriggerWorkspace.setState({
    version: state.version + 1,
    mapView:
      map && trigger
        ? buildEditorMapView(map, toTriggerDef(trigger))
        : map
          ? buildEditorMapView(map)
          : null,
  });
}

function findNode(trigger: DraftTrigger, uid: number): DraftComponent | undefined {
  let found: DraftComponent | undefined;
  const roots: DraftComponent[] = [trigger.when, ...trigger.effects, ...trigger.components];
  for (const root of roots) {
    walkDraft(root, (node) => {
      if (node.uid === uid) found = node;
    });
  }
  return found;
}

function slotKindOf(parent: DraftComponent, slot: string): ComponentFamily | null {
  const def = defOfDraft(parent);
  if (!def) return null;
  return def.slots?.find((entry) => entry.name === slot)?.slotKind ?? null;
}

export const useTriggerWorkspace = create<TriggerWorkspaceState>((set, get) => ({
  version: 0,
  folderMapId: null,
  folders: [],
  folderTriggers: {},
  editing: null,
  trigger: null,
  mapView: null,
  hint: '',
  hintError: false,
  errorUid: null,
  ctxMenu: null,
  pick: null,

  setHint: (text, isError = false) => set({ hint: text, hintError: isError }),
  setCtxMenu: (ctxMenu) => set({ ctxMenu }),
  handleBoardClick: () => undefined,

  initForMap: () => {
    const map = currentMap();
    if (!map) return;
    const editorId = useEditorStore.getState().editorId;
    const state = get();
    if (state.folderMapId === editorId && state.folders.length > 0) return;
    const valid = new Set((map.triggers ?? []).map((trigger) => trigger.id));
    set({ folderMapId: editorId, editing: null, trigger: null, hint: '' });
    folders.loadFolderMeta(map, valid);
    folders.sanitizeFolders(valid);
    folders.syncEditorMetaToMap();
    bumpFolders();
    refresh();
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
    resetIds();
    const mapView = buildEditorMapView(map);
    const context: DraftSessionContext = {
      ids,
      defaults: defaultsForMap(mapView),
      mapView,
      triggerIds: [...used, id],
      textIds: mapView.texts().map((option) => String(option.value)),
      varIds: mapView.vars().map((option) => String(option.value)),
      macros: map.macros ?? [],
    };
    const trigger = createDraftTrigger(id, context);
    trigger.priority = (map.triggers ?? []).length;
    trigger.once = true;
    const target = folderId || folders.defaultTargetFolder() || get().folders[0]?.id || null;
    if (target) folders.assignTriggerToFolder(id, target);
    set({
      editing: { id, isNew: true, priority: trigger.priority, onceMode: 'once', delay: null, folderId: target },
      trigger,
      hint: `正在编辑「${id}」`,
      hintError: false,
      errorUid: null,
      ctxMenu: null,
    });
    bumpFolders();
    refresh();
    useEditorStore.getState().setTool('script');
  },

  startEditTrigger: (id) => {
    const map = currentMap();
    if (!map) return;
    const source = (map.triggers ?? []).find((trigger) => trigger.id === id);
    if (!source) return;
    resetIds(source);
    const trigger = fromTriggerDef(source, ids);
    const folder = folders.folderOfTrigger(id);
    set({
      editing: {
        id,
        isNew: false,
        priority: trigger.priority,
        onceMode: trigger.once ? 'once' : 'repeat',
        delay: trigger.delay ?? null,
        folderId: folder?.id ?? null,
      },
      trigger,
      hint: `正在编辑「${id}」`,
      hintError: false,
      errorUid: null,
      ctxMenu: null,
    });
    refresh();
    useEditorStore.getState().setTool('script');
  },

  cancelEdit: () => {
    set({ editing: null, trigger: null, hint: '', hintError: false, errorUid: null, ctxMenu: null });
    useEditorStore.getState().setTool('paint');
    refresh();
  },

  submit: () => {
    const state = get();
    if (!state.editing || !state.trigger) return false;
    const editing = state.editing;
    const map = currentMap();
    try {
      if (!map) throw new Error('没有地图');
      if (editing.isNew && (map.triggers ?? []).some((trigger) => trigger.id === editing.id)) {
        throw new Error(`触发器 id「${editing.id}」已存在`);
      }
      const context = sessionContext(state.trigger);
      const result = submitDraftTrigger(state.trigger, context);
      const firstError = result.issues.find((issue) => issue.severity === 'error');
      if (!result.def || firstError) {
        set({
          hint: firstError ? `${firstError.message}${firstError.path ? `（${firstError.path}）` : ''}` : '校验未通过',
          hintError: true,
          version: state.version + 1,
        });
        return false;
      }
      const def = result.def;
      useEditorStore.getState().commit((current) => {
        current.triggers = Array.isArray(current.triggers) ? current.triggers.slice() : [];
        const index = current.triggers.findIndex((trigger) => trigger.id === editing.id);
        if (index >= 0) current.triggers[index] = def;
        else current.triggers.push(def);
        current.trigger_schema_version = 4;
        folders.orderMapTriggers(current);
      });
      if (editing.isNew) {
        const folderId = editing.folderId || folders.defaultTargetFolder();
        if (folderId) folders.assignTriggerToFolder(editing.id, folderId);
      }
      folders.syncEditorMetaToMap();
      set({
        editing: null,
        trigger: null,
        hint: `已提交触发器「${editing.id}」`,
        hintError: false,
        errorUid: null,
      });
      bumpFolders();
      refresh();
      useEditorStore.getState().setStatus(`已提交触发器「${editing.id}」`);
      useEditorStore.getState().setTool('paint');
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      set({ hint: message, hintError: true, version: state.version + 1 });
      useEditorStore.getState().setStatus(message, 'error');
      return false;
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
        ? { editing: null, trigger: null, hint: '' }
        : { hint: `已删除触发器「${id}」` }),
      hintError: false,
    });
    bumpFolders();
    refresh();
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
      const renameInTree = (node: ComponentNode): void => {
        walkComponent(node, '', (component) => {
          if (component.op === 'trigger_fired') {
            const ref = component.params.trigger_id;
            if (ref?.kind === 'literal' && ref.value === oldId) ref.value = id;
          }
          if (component.op === 'state_assert') {
            const param = component.params.path;
            if (param?.kind === 'literal' && typeof param.value === 'string') {
              param.value = param.value.replaceAll(`firedCounts.${oldId}`, `firedCounts.${id}`);
            }
          }
        });
      };
      for (const trigger of current.triggers ?? []) {
        renameInTree(trigger.when);
        trigger.effects.forEach(renameInTree);
        trigger.components?.forEach((entry) => renameInTree(entry.node));
      }
      const target = (current.triggers ?? []).find((trigger) => trigger.id === oldId);
      if (target) target.id = id;
    });
    const state = get();
    if (state.trigger) {
      renameRefsInNode(state.trigger.when, oldId, id);
      state.trigger.effects.forEach((effect) => renameRefsInNode(effect, oldId, id));
      state.trigger.components.forEach((component) => renameRefsInNode(component, oldId, id));
      state.trigger.id = state.trigger.id === oldId ? id : state.trigger.id;
    }
    folders.renameTriggerInFolders(oldId, id);
    folders.syncEditorMetaToMap();
    set({
      ...(state.editing?.id === oldId ? { editing: { ...state.editing, id } } : {}),
      hint: `已改名为「${id}」`,
      hintError: false,
    });
    bumpFolders();
    refresh();
    return true;
  },

  setPriority: (id, priority) => {
    const state = get();
    if (state.editing?.id === id && state.trigger) {
      state.trigger.priority = priority;
      set({ editing: { ...state.editing, priority } });
      refresh();
      return;
    }
    useEditorStore.getState().commit((map) => {
      const target = (map.triggers ?? []).find((trigger) => trigger.id === id);
      if (target) target.priority = priority;
    });
    refresh();
  },

  setOnceMode: (mode) => {
    const state = get();
    if (!state.editing || !state.trigger) return;
    state.trigger.once = mode === 'once';
    set({ editing: { ...state.editing, onceMode: mode } });
    refresh();
  },

  setDelay: (delay) => {
    const state = get();
    if (!state.editing || !state.trigger) return;
    if (delay) state.trigger.delay = { ...delay };
    else delete state.trigger.delay;
    set({ editing: { ...state.editing, delay } });
    refresh();
  },

  addFolder: (parentId) => {
    folders.createFolder(parentId ?? null);
    folders.syncEditorMetaToMap();
    bumpFolders();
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
    bumpFolders();
  },
  renameFolder: (folderId, name) => {
    const folder = get().folders.find((entry) => entry.id === folderId);
    if (!folder) return;
    const trimmed = name.trim();
    if (trimmed) folder.name = trimmed;
    folders.syncEditorMetaToMap();
    bumpFolders();
  },
  toggleFolder: (folderId) => {
    const folder = get().folders.find((entry) => entry.id === folderId);
    if (!folder) return;
    folder.collapsed = !folder.collapsed;
    bumpFolders();
  },
  moveTriggerToFolder: (triggerId, folderId) => {
    folders.assignTriggerToFolder(triggerId, folderId);
    useEditorStore.getState().commit((map) => folders.orderMapTriggers(map));
    folders.syncEditorMetaToMap();
    bumpFolders();
  },
  moveTriggerToTrigger: (triggerId, targetFolderId, targetId, before) => {
    moveTriggerToTriggerModel(triggerId, targetFolderId, targetId, before);
    useEditorStore.getState().commit((map) => folders.orderMapTriggers(map));
    folders.syncEditorMetaToMap();
    bumpFolders();
  },

  addEffect: (op) => {
    const state = get();
    if (!state.trigger) return;
    const def = getComponent('effect', op);
    if (!def) return;
    const map = currentMap();
    const mapView = map ? buildEditorMapView(map, toTriggerDef(state.trigger)) : null;
    if (!mapView) return;
    const child = createDraftDefault(def, defaultsForMap(mapView), ids);
    state.trigger.effects.push(child);
    refresh();
  },

  addMacroEffect: (macro) => {
    const state = get();
    if (!state.trigger) return;
    const map = currentMap();
    const mapView = map ? buildEditorMapView(map, toTriggerDef(state.trigger)) : null;
    if (!mapView) return;
    state.trigger.effects.push(createMacroDraft(macro, ids, defaultsForMap(mapView)));
    refresh();
  },

  addSlotChild: (parentUid, slot, op) => {
    const state = get();
    if (!state.trigger) return;
    const parent = findNode(state.trigger, parentUid);
    if (!parent) return;
    const kind = slotKindOf(parent, slot);
    if (!kind) return;
    const def = getComponent(kind, op);
    if (!def) return;
    const map = currentMap();
    const mapView = map ? buildEditorMapView(map, toTriggerDef(state.trigger)) : null;
    if (!mapView) return;
    const child = createDraftDefault(def, defaultsForMap(mapView), ids);
    if (!insertSlotChild(state.trigger.when, parentUid, slot, child)) {
      for (const effect of state.trigger.effects) {
        if (insertSlotChild(effect, parentUid, slot, child)) break;
      }
    }
    for (const component of state.trigger.components) {
      if (insertSlotChild(component, parentUid, slot, child)) break;
    }
    refresh();
  },

  addMacroSlotChild: (parentUid, slot, macro) => {
    const state = get();
    if (!state.trigger) return;
    const parent = findNode(state.trigger, parentUid);
    if (!parent) return;
    const map = currentMap();
    const mapView = map ? buildEditorMapView(map, toTriggerDef(state.trigger)) : null;
    if (!mapView) return;
    const child = createMacroDraft(macro, ids, defaultsForMap(mapView));
    if (!insertSlotChild(state.trigger.when, parentUid, slot, child)) {
      for (const effect of state.trigger.effects) {
        if (insertSlotChild(effect, parentUid, slot, child)) break;
      }
    }
    for (const component of state.trigger.components) {
      if (insertSlotChild(component, parentUid, slot, child)) break;
    }
    refresh();
  },

  removeNode: (uid) => {
    const state = get();
    if (!state.trigger) return;
    state.trigger.effects = state.trigger.effects.filter((effect) => effect.uid !== uid);
    const cleaned = state.trigger.effects.map((effect) => removeSlotChild(effect, uid) ?? effect);
    state.trigger.effects = cleaned;
    state.trigger.components = state.trigger.components.filter((component) => component.uid !== uid);
    refresh();
  },

  moveEffect: (index, delta) => {
    const state = get();
    if (!state.trigger) return;
    const effects = state.trigger.effects;
    const target = index + delta;
    if (target < 0 || target >= effects.length) return;
    const [item] = effects.splice(index, 1);
    effects.splice(target, 0, item);
    refresh();
  },

  updateParam: (uid, key, value) => {
    const state = get();
    if (!state.trigger) return;
    const node = findNode(state.trigger, uid);
    if (!node) return;
    setParamValue(node, key, value);
    refresh();
  },

  setPatchField: (uid, key, field, value) => {
    const state = get();
    if (!state.trigger) return;
    const node = findNode(state.trigger, uid);
    if (!node || isDraftMacro(node)) return;
    const patch = node.params[key];
    if (patch?.kind !== 'patch') {
      node.params[key] = { kind: 'patch', fields: { [field]: value } };
      refresh();
      return;
    }
    patch.fields[field] = value;
    refresh();
  },

  attachRefTo: (uid, key, cid) => {
    const state = get();
    if (!state.trigger) return;
    const node = findNode(state.trigger, uid);
    if (!node) return;
    attachRef(node, key, cid, ids);
    refresh();
  },

  replaceWithValue: (uid, key, op) => {
    const state = get();
    if (!state.trigger || !state.mapView) return;
    const node = findNode(state.trigger, uid);
    if (!node || isDraftMacro(node)) return;
    const def = getComponent('value', op);
    if (!def) return;
    node.params[key] = {
      kind: 'value',
      node: createDraftDefault(def, defaultsForMap(state.mapView), ids),
    };
    refresh();
  },

  replacePatchWithValue: (uid, key, op) => {
    const state = get();
    if (!state.trigger || !state.mapView) return;
    const node = findNode(state.trigger, uid);
    if (!node || isDraftMacro(node)) return;
    const def = getComponent('value', op);
    if (!def) return;
    if (node.params.patch?.kind !== 'patch') node.params.patch = { kind: 'patch', fields: {} };
    (node.params.patch as { fields: Record<string, DraftParam> }).fields[key] = {
      kind: 'value',
      node: createDraftDefault(def, defaultsForMap(state.mapView), ids),
    };
    refresh();
  },

  replaceArgWithValue: (uid, arg, op) => {
    const state = get();
    if (!state.trigger || !state.mapView) return;
    const node = findNode(state.trigger, uid);
    if (!node || isDraftMacro(node)) return;
    const def = getComponent('value', op);
    if (!def) return;
    if (node.params.args?.kind !== 'args') node.params.args = { kind: 'args', fields: {} };
    (node.params.args as { fields: Record<string, DraftParam> }).fields[arg] = {
      kind: 'value',
      node: createDraftDefault(def, defaultsForMap(state.mapView), ids),
    };
    refresh();
  },

  toLiteral: (uid, key) => {
    const state = get();
    if (!state.trigger || !state.mapView) return;
    const node = findNode(state.trigger, uid);
    if (!node || isDraftMacro(node)) return;
    const def = defOfDraft(node);
    const param = def?.params.find((entry) => entry.key === key);
    if (!param) return;
    const typeId = paramSelectedType(param);
    if (!typeId) return;
    const value = typeDefault(typeId, defaultsForMap(state.mapView));
    const multi = param.type.kind === 'static' && param.type.accepted.length > 1;
    const keepType = multi || parseGenericTypeId(typeId) !== null;
    node.params[key] = keepType
      ? { kind: 'literal', type: typeId, value: value ?? 0 }
      : { kind: 'literal', value: value ?? 0 };
    refresh();
  },

  setListFromArg: (uid, arg) => {
    const state = get();
    if (!state.trigger) return;
    const node = findNode(state.trigger, uid);
    if (!node || isDraftMacro(node)) return;
    if (arg) node.listFromArg = arg;
    else delete node.listFromArg;
    refresh();
  },

  addFreeValue: (op) => {
    const state = get();
    if (!state.trigger) return;
    const def = getComponent('value', op);
    if (!def) return;
    const map = currentMap();
    const mapView = map ? buildEditorMapView(map, toTriggerDef(state.trigger)) : null;
    if (!mapView) return;
    state.trigger.components.push(
      createFreeValue(def, {
        ids,
        defaults: defaultsForMap(mapView),
        mapView,
        triggerIds: (map?.triggers ?? []).map((trigger) => trigger.id),
        textIds: [],
        varIds: [],
        macros: map?.macros ?? [],
      }),
    );
    refresh();
  },

  removeFreeValue: (uid) => {
    const state = get();
    if (!state.trigger) return;
    state.trigger.components = state.trigger.components.filter(
      (component) => component.uid !== uid,
    );
    refresh();
  },

  importLibrary: (entry) => {
    const state = get();
    if (!state.trigger) return;
    const map = currentMap();
    const mapView = map ? buildEditorMapView(map, toTriggerDef(state.trigger)) : null;
    if (!mapView) return;
    state.trigger.components.push(
      importLibraryEntry(entry, {
        ids,
        defaults: defaultsForMap(mapView),
        mapView,
        triggerIds: (map?.triggers ?? []).map((trigger) => trigger.id),
        textIds: [],
        varIds: [],
        macros: map?.macros ?? [],
      }),
    );
    refresh();
  },

  copyNode: (uid) => {
    const state = get();
    if (!state.trigger) return;
    const node = findNode(state.trigger, uid);
    if (!node) return;
    const clone = cloneDraft(node, ids, true);
    if (state.trigger.effects.some((effect) => effect.uid === uid)) {
      state.trigger.effects.push(clone);
    } else if (state.trigger.components.some((component) => component.uid === uid)) {
      state.trigger.components.push(clone);
    }
    refresh();
  },
}));
