// 新触发器编辑器的 React 状态：草稿、文件夹、吸附、对话框。
// 构建/校验/文件夹/值组件全部调用 legacy 下已抽出的纯模块，不重写判定。
import { create } from 'zustand';
import { defOf, defOfOp } from '../legacy/catalog';
import { createTriggerBuild } from '../legacy/trigger-build';
import { createTriggerFolders } from '../legacy/trigger-folders';
import { createTriggerModel, type TriggerDraftNode } from '../legacy/trigger-model';
import { createTriggerParamHelpers } from '../legacy/trigger-params';
import StatePaths from '../legacy/statepaths';
import * as ValueModel from '../legacy/trigger-value-model';
import { useEditorStore } from '../store/editorStore';
import { defaultPathArg, mapStateCtx, patchDefaultValue, patchParamsOf, specialComponentPath, specialPathComponent } from './helpers';
import { boardPickValue, ruleOf, type PickKind } from './pick-rules';
import { canDropNode } from './dnd';

const PHASES = ['PREPARE', 'ACTION', 'ADD_POINT', 'END'];
const TERRAINS = [0, 1, 3, 4, 5];
const AI_LEVELS = [1, 2, 3, 255];
const SCREEN_POSITIONS = ['top', 'center', 'bottom', 'left', 'right', 'top-left', 'top-right', 'bottom-left', 'bottom-right'];

export interface EditingTrigger {
  id: string;
  isNew?: boolean;
  src?: Record<string, unknown>;
  priority: number;
  onceMode: 'once' | 'repeat';
  delay: { amount: number; unit: 'intent' | 'turn' | 'round' } | null;
  folderId?: string | null;
}

export interface PickState {
  kind: PickKind;
  label: string;
  onValue: (value: string | number) => void;
  anchor?: HTMLElement | null;
}

export type DialogState =
  | { type: 'value'; uid: number; key: string; special?: boolean; specialKind?: string }
  | { type: 'text'; uid: number; key: string }
  | { type: 'order'; uid: number; key: string }
  | { type: 'pickText'; title: string; items: Array<{ id: string; label: string }>; onPick: (id: string) => void }
  | { type: 'freeValue'; index: number };

let uidSeq = 1;
let cidSeq = 1;
const usedCids = new Set<string>();

function resetCids(seed?: unknown): void {
  uidSeq = 1;
  cidSeq = 1;
  usedCids.clear();
  const walk = (v: unknown): void => {
    if (!v || typeof v !== 'object') return;
    const o = v as Record<string, unknown>;
    if (typeof o.cid === 'string' && o.cid) usedCids.add(o.cid);
    if (Array.isArray(o.items)) o.items.forEach(walk);
    if (Array.isArray(o.effects)) o.effects.forEach(walk);
    if (o.item) walk(o.item);
  };
  walk(seed);
}

function nextUid(): number {
  const id = uidSeq;
  uidSeq += 1;
  return id;
}
function nextCid(): string {
  let cid = '';
  do {
    cid = `c${cidSeq}`;
    cidSeq += 1;
  } while (usedCids.has(cid));
  usedCids.add(cid);
  return cid;
}
function registerCid(cid: unknown): void {
  if (typeof cid === 'string' && cid) usedCids.add(cid);
}

const paramsHelper = createTriggerParamHelpers({
  PHASES,
  TERRAINS,
  TERRAIN_ALIASES: { 虚空: 5, 平原: 0, 海洋: 3, 山地: 4, 据点: 1 },
  SCREEN_POSITIONS,
  AI_LEVELS,
});

const model = createTriggerModel({
  getState: () => useTriggerWorkspace.getState() as never,
  getMap: () => useEditorStore.getState().map as never,
  nextUid,
  nextCid: () => nextCid(),
  registerCid,
  patchParamsOf,
  patchDefaultValue,
  specialPathComponent,
});

const build = createTriggerBuild({
  getState: () => useTriggerWorkspace.getState() as never,
  getMap: () => useEditorStore.getState().map as never,
  convertParam: paramsHelper.convertParam,
  refKindOf: paramsHelper.refKindOf,
  refFilterType: paramsHelper.refFilterType,
  isListRefKind: paramsHelper.isListRefKind,
  refStateKindOk: paramsHelper.refStateKindOk,
  pathArgFilterType: paramsHelper.pathArgFilterType,
  mapStateCtx: () => mapStateCtx(useEditorStore.getState().map as never, model.collectTextIds, model.collectVarIds),
  defaultPathArg,
  specialPathComponent,
  specialComponentPath: (comp: unknown) =>
    specialComponentPath(comp, {
      defaultArg: (kind) =>
        defaultPathArg(
          kind,
          mapStateCtx(useEditorStore.getState().map as never, model.collectTextIds, model.collectVarIds),
        ),
    }),
  findTextDefinition: model.findTextDefinition,
  findChoiceTextDefinition: model.findChoiceTextDefinition,
  encodePlacement: model.encodePlacement,
  collectTextIds: model.collectTextIds,
  collectVarIds: model.collectVarIds,
  PHASES,
  TERRAINS,
  AI_LEVELS,
});

const folders = createTriggerFolders({
  getState: () => useTriggerWorkspace.getState() as never,
  getMap: () => useEditorStore.getState().map as never,
  getMapId: () => useEditorStore.getState().editorId,
});

export interface WorkspaceState {
  version: number;
  folderMapId: string | null;
  folders: Array<{ id: string; name: string; collapsed: boolean; parentId: string | null }>;
  folderTriggers: Record<string, string[]>;
  editing: EditingTrigger | null;
  cond: TriggerDraftNode[];
  eff: TriggerDraftNode[];
  free: TriggerDraftNode[];
  freeValues: Array<Record<string, unknown>>;
  pick: PickState | null;
  dialog: DialogState | null;
  ctxMenu: { x: number; y: number; triggerId?: string; nodeUid?: number } | null;
  hint: string;
  hintError: boolean;
  initForMap: () => void;
  bump: () => void;
  setHint: (text: string, isError?: boolean) => void;
  startNewTrigger: (folderId?: string | null, idOverride?: string) => void;
  startEditTrigger: (id: string) => void;
  cancelEdit: () => void;
  submit: () => boolean;
  deleteTrigger: (id: string) => void;
  renameTrigger: (oldId: string, newId: string) => boolean;
  setPriority: (id: string, priority: number) => void;
  addFolder: (parentId?: string | null) => void;
  deleteFolder: (folderId: string) => void;
  renameFolder: (folderId: string, name: string) => void;
  toggleFolder: (folderId: string) => void;
  moveTriggerToFolder: (triggerId: string, folderId: string) => void;
  moveTriggerToTrigger: (triggerId: string, targetFolderId: string, targetId: string, before: boolean) => void;
  addNode: (kind: 'condition' | 'effect', op: string, target: 'cond' | 'eff' | 'free' | 'group', groupUid?: number) => void;
  removeNode: (uid: number) => void;
  moveNode: (uid: number, target: 'cond' | 'eff' | 'free' | 'group', index: number, groupUid?: number) => void;
  updateNode: (uid: number, fn: (node: TriggerDraftNode) => void) => void;
  updateParam: (uid: number, key: string, value: string) => void;
  setNodeRef: (uid: number, key: string, comp: Record<string, unknown> | undefined) => void;
  setChoiceOptions: (uid: number, options: string[]) => void;
  openValueDialog: (uid: number, key: string) => void;
  openSpecialValueDialog: (uid: number, key: string, kind: string) => void;
  setSpecialValue: (uid: number, key: string, comp: Record<string, unknown> | undefined) => void;
  takeFreeValueSpecial: (index: number, uid: number, key: string, kind: string) => boolean;
  openFreeValueDialog: (index: number) => void;
  addFreeValue: (mode: string) => void;
  updateFreeValue: (index: number, comp: Record<string, unknown>) => void;
  removeFreeValue: (index: number) => void;
  takeFreeValue: (index: number, uid: number, key: string) => boolean;
  openTextDialog: (uid: number, key: string) => void;
  openOrderDialog: (uid: number, key: string) => void;
  closeDialog: () => void;
  setCtxMenu: (menu: WorkspaceState['ctxMenu']) => void;
  armPick: (kind: PickKind, label: string, onValue: (value: string | number) => void, anchor?: HTMLElement | null) => void;
  cancelPick: () => void;
  handleBoardClick: (index: number) => void;
  handlePlayerPick: (seat: number) => void;
  handleTriggerPick: (triggerId: string) => void;
  pickText: (id: string) => void;
  setEditingMeta: (partial: Partial<Pick<EditingTrigger, 'priority' | 'onceMode' | 'delay'>>) => void;
}

function findNodeByUid(uid: number): TriggerDraftNode | null {
  const found = model.findEntry(uid) as { node: TriggerDraftNode } | null;
  return found?.node ?? null;
}

function moveTriggerToFolderModel(triggerId: string, folderId: string): void {
  const s = useTriggerWorkspace.getState();
  if (!s.folders.some((f) => f.id === folderId)) return;
  for (const folder of s.folders) {
    s.folderTriggers[folder.id] = (s.folderTriggers[folder.id] || []).filter((id) => id !== triggerId);
  }
  (s.folderTriggers[folderId] ??= []).push(triggerId);
  folders.expandFolderAncestors(folderId);
}

function moveTriggerToTriggerModel(
  triggerId: string,
  targetFolderId: string,
  targetId: string,
  before: boolean,
): void {
  const s = useTriggerWorkspace.getState();
  if (!s.folderTriggers[targetFolderId]) return;
  for (const folder of s.folders) {
    s.folderTriggers[folder.id] = (s.folderTriggers[folder.id] || []).filter((id) => id !== triggerId);
  }
  const list = s.folderTriggers[targetFolderId];
  const index = list.indexOf(targetId);
  const insert = index < 0 ? list.length : index + (before ? 0 : 1);
  list.splice(insert, 0, triggerId);
}

function deleteFolderModel(folderId: string): void {
  const s = useTriggerWorkspace.getState();
  const folder = s.folders.find((f) => f.id === folderId);
  if (!folder || s.folders.length <= 1) return;
  const parentId = folder.parentId ?? null;
  for (const child of s.folders) {
    if (child.parentId === folder.id) child.parentId = parentId;
  }
  const moved = s.folderTriggers[folder.id] || [];
  s.folders = s.folders.filter((f) => f.id !== folder.id);
  delete s.folderTriggers[folder.id];
  let targetId: string | null = parentId;
  if (!targetId) targetId = s.folders.find((f) => !f.parentId)?.id ?? null;
  if (!targetId) {
    const created = folders.createFolder(null, '文件夹 1');
    targetId = created.id;
  }
  for (const id of moved) {
    if (!(s.folderTriggers[targetId] || []).includes(id)) {
      (s.folderTriggers[targetId] ??= []).push(id);
    }
  }
}

function currentMap() {
  return useEditorStore.getState().map;
}

function syncFolders(set: (partial: Partial<WorkspaceState>) => void): void {
  const s = useTriggerWorkspace.getState();
  set({ folders: s.folders, folderTriggers: s.folderTriggers, folderMapId: s.folderMapId });
}

function triggerTexts(triggerId: string): Array<{ id: string; label: string }> {
  const s = useTriggerWorkspace.getState();
  const map = currentMap();
  if (!map) return [];
  const editingId = s.editing?.id;
  const effects =
    editingId && triggerId === editingId
      ? s.eff.map((n) => ({ op: n.op, text_id: n.params?.text_id, text: n.params?.text }))
      : ((map.triggers || []).find((t) => t.id === triggerId)?.effects as Array<Record<string, unknown>> | undefined) || [];
  const out: Array<{ id: string; label: string }> = [];
  for (const e of effects) {
    if (e && (e.op === 'show_text' || e.op === 'show_choice_text' || e.op === 'hide_text') && e.text_id) {
      const id = String(e.text_id);
      if (!out.some((x) => x.id === id)) out.push({ id, label: `${id} · ${String(e.text || '（空文本）')}` });
    }
  }
  return out;
}

function triggerVars(triggerId: string): Array<{ id: string; label: string }> {
  const s = useTriggerWorkspace.getState();
  const map = currentMap();
  if (!map) return [];
  const editingId = s.editing?.id;
  const effects =
    editingId && triggerId === editingId
      ? s.eff.map((n) => ({ op: n.op, var_id: n.params?.var_id }))
      : ((map.triggers || []).find((t) => t.id === triggerId)?.effects as Array<Record<string, unknown>> | undefined) || [];
  const out: Array<{ id: string; label: string }> = [];
  for (const e of effects) {
    if (e && e.op === 'declare' && e.var_id) {
      const id = String(e.var_id);
      if (!out.some((x) => x.id === id)) out.push({ id, label: id });
    }
  }
  return out;
}

export const useTriggerWorkspace = create<WorkspaceState>((set, get) => ({
  version: 0,
  folderMapId: null,
  folders: [],
  folderTriggers: {},
  editing: null,
  cond: [],
  eff: [],
  free: [],
  freeValues: [],
  pick: null,
  dialog: null,
  ctxMenu: null,
  hint: '',
  hintError: false,

  bump: () => set((s) => ({ version: s.version + 1 })),
  setHint: (text, isError = false) => set({ hint: text, hintError: isError }),

  initForMap: () => {
    const map = currentMap();
    if (!map) return;
    const editorId = useEditorStore.getState().editorId;
    if (get().folderMapId === editorId && get().folders.length) return;
    resetCids(map);
    folders.ensureFolders(map as never);
    const s = get();
    set({
      folderMapId: editorId,
      folders: s.folders,
      folderTriggers: s.folderTriggers,
      editing: null,
      cond: [],
      eff: [],
      free: [],
      freeValues: [],
      pick: null,
      version: s.version + 1,
    });
  },

  startNewTrigger: (folderId, idOverride) => {
    const map = currentMap();
    if (!map) {
      get().setHint('没有地图，无法创建触发器', true);
      return;
    }
    const used = new Set((map.triggers || []).map((t) => t.id));
    let n = (map.triggers || []).length + 1;
    let id = '';
    if (idOverride) id = idOverride;
    else {
      do {
        id = `trigger_${model.padSeq(n)}`;
        n += 1;
      } while (used.has(id));
    }
    const target = folderId || folders.defaultTargetFolder() || get().folders[0]?.id || null;
    if (target) folders.assignTriggerToFolder(id, target);
    const s = get();
    set({
      editing: {
        id,
        isNew: true,
        priority: (map.triggers || []).length,
        onceMode: 'once',
        delay: null,
        folderId: target,
      },
      cond: [],
      eff: [],
      free: [],
      freeValues: [],
      pick: null,
      hint: `正在编辑「${id}」`,
      hintError: false,
      version: s.version + 1,
    });
    syncFolders(set);
    useEditorStore.getState().setTool('script');
  },

  startEditTrigger: (id) => {
    const map = currentMap();
    if (!map) return;
    const trigger = (map.triggers || []).find((t) => t.id === id);
    if (!trigger) return;
    const src = JSON.parse(JSON.stringify(trigger)) as Record<string, unknown>;
    resetCids(src);
    const cond = [model.dslToNode(src.when)];
    const eff = ((src.effects || []) as unknown[]).map((e) => model.dslToNode(e));
    const folder = folders.folderOfTrigger(id);
    const s = get();
    set({
      editing: {
        id,
        isNew: false,
        src,
        priority: Number.isInteger(src.priority) ? (src.priority as number) : 0,
        onceMode: src.once === true ? 'once' : 'repeat',
        delay: src.delay ? (src.delay as EditingTrigger['delay']) : null,
        folderId: folder?.id ?? null,
      },
      cond,
      eff,
      free: [],
      freeValues: [],
      pick: null,
      hint: `正在编辑「${id}」`,
      hintError: false,
      version: s.version + 1,
    });
    useEditorStore.getState().setTool('script');
  },

  cancelEdit: () => {
    const s = get();
    set({ editing: null, cond: [], eff: [], free: [], freeValues: [], pick: null, hint: '', version: s.version + 1 });
    useEditorStore.getState().setTool('paint');
  },

  submit: () => {
    const s = get();
    if (!s.editing) return false;
    try {
      const trigger = build.buildTrigger();
      const renames = build.collectTextIdRenames();
      const map = currentMap();
      if (!map) throw new Error('没有地图');
      const editing = s.editing;
      if (editing.isNew && (map.triggers || []).some((t) => t.id === editing.id)) {
        throw new Error(`触发器 id「${editing.id}」已存在`);
      }
      const folderId = editing.folderId || folders.folderOfTrigger(editing.id)?.id || folders.defaultTargetFolder();
      useEditorStore.getState().commit((m) => {
        for (const t of m.triggers || []) build.applyTextIdRenamesToTrigger(t as never, renames);
        build.applyTextIdRenamesToTrigger(trigger as never, renames);
        m.triggers = Array.isArray(m.triggers) ? m.triggers.slice() : [];
        if (editing.isNew) {
          m.triggers.push(trigger as never);
          folders.orderMapTriggers(m as never);
        } else {
          const i = m.triggers.findIndex((t) => t.id === editing.id);
          if (i >= 0) m.triggers[i] = trigger as never;
          else m.triggers.push(trigger as never);
        }
        m.trigger_schema_version = 2;
      });
      if (editing.isNew && folderId) folders.assignTriggerToFolder(editing.id, folderId);
      folders.syncEditorMetaToMap();
      set({
        editing: null,
        cond: [],
        eff: [],
        free: [],
        freeValues: [],
        pick: null,
        hint: `已提交触发器「${editing.id}」`,
        hintError: false,
        version: s.version + 1,
      });
      syncFolders(set);
      useEditorStore.getState().setStatus(
        renames.size
          ? `已提交触发器「${editing.id}」，并同步 ${renames.size} 个文本 id 的引用`
          : `已提交触发器「${editing.id}」`,
      );
      useEditorStore.getState().setTool('paint');
      return true;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      set({ hint: msg, hintError: true, version: s.version + 1 });
      useEditorStore.getState().setStatus(msg, 'error');
      return false;
    }
  },

  deleteTrigger: (id) => {
    const map = currentMap();
    if (!map) return;
    useEditorStore.getState().commit((m) => {
      m.triggers = (m.triggers || []).filter((t) => t.id !== id);
    });
    folders.removeTriggerFromFolders(id);
    folders.syncEditorMetaToMap();
    const s = get();
    set({
      ...(s.editing?.id === id
        ? { editing: null, cond: [], eff: [], free: [], freeValues: [], pick: null, hint: '' }
        : { hint: `已删除触发器「${id}」` }),
      hintError: false,
      version: s.version + 1,
    });
    syncFolders(set);
  },

  renameTrigger: (oldId, newId) => {
    const map = currentMap();
    if (!map) return false;
    const id = newId.trim();
    if (!id || id.length > 64 || id === 'any') {
      get().setHint('触发器 id 不能为空、不能超过 64 字符、不能为 any', true);
      return false;
    }
    if ((map.triggers || []).some((t) => t.id === id)) {
      get().setHint(`触发器「${id}」已存在`, true);
      return false;
    }
    useEditorStore.getState().commit((m) => {
      const t = (m.triggers || []).find((x) => x.id === oldId);
      if (t) t.id = id;
      const walk = (node: Record<string, unknown>): void => {
        if (!node) return;
        if ((node.op === 'and' || node.op === 'or') && Array.isArray(node.items)) {
          (node.items as Record<string, unknown>[]).forEach(walk);
          return;
        }
        if (node.op === 'not') walk(node.item as Record<string, unknown>);
        if (node.op === 'trigger_fired' && node.trigger_id === oldId) node.trigger_id = id;
      };
      for (const trigger of m.triggers || []) walk(trigger.when as unknown as Record<string, unknown>);
    });
    folders.renameTriggerInFolders(oldId, id);
    folders.syncEditorMetaToMap();
    const s = get();
    set({
      ...(s.editing?.id === oldId ? { editing: { ...s.editing, id } } : {}),
      hint: `已改名为「${id}」`,
      hintError: false,
      version: s.version + 1,
    });
    syncFolders(set);
    return true;
  },

  setPriority: (id, priority) => {
    const s = get();
    if (s.editing?.id === id) {
      set({ editing: { ...s.editing, priority }, version: s.version + 1 });
      return;
    }
    useEditorStore.getState().commit((m) => {
      const t = (m.triggers || []).find((x) => x.id === id);
      if (t) t.priority = priority;
    });
    set({ version: s.version + 1 });
  },

  addFolder: (parentId) => {
    folders.createFolder(parentId ?? null);
    folders.syncEditorMetaToMap();
    const s = get();
    set({ version: s.version + 1 });
    syncFolders(set);
  },
  deleteFolder: (folderId) => {
    const folder = get().folders.find((f) => f.id === folderId);
    if (!folder) return;
    if (get().folders.length <= 1) {
      get().setHint('至少保留一个触发器文件夹', true);
      return;
    }
    deleteFolderModel(folderId);
    useEditorStore.getState().commit((m) => folders.orderMapTriggers(m as never));
    folders.syncEditorMetaToMap();
    const s = get();
    set({ version: s.version + 1, hint: `已删除文件夹「${folder.name}」`, hintError: false });
    syncFolders(set);
  },
  renameFolder: (folderId, name) => {
    const folder = get().folders.find((f) => f.id === folderId);
    if (!folder) return;
    const trimmed = name.trim();
    if (trimmed) folder.name = trimmed;
    folders.syncEditorMetaToMap();
    const s = get();
    set({ version: s.version + 1 });
    syncFolders(set);
  },
  toggleFolder: (folderId) => {
    const folder = get().folders.find((f) => f.id === folderId);
    if (!folder) return;
    folder.collapsed = !folder.collapsed;
    const s = get();
    set({ version: s.version + 1 });
    syncFolders(set);
  },
  moveTriggerToFolder: (triggerId, folderId) => {
    moveTriggerToFolderModel(triggerId, folderId);
    useEditorStore.getState().commit((m) => folders.orderMapTriggers(m as never));
    folders.syncEditorMetaToMap();
    const s = get();
    set({ version: s.version + 1 });
    syncFolders(set);
  },
  moveTriggerToTrigger: (triggerId, targetFolderId, targetId, before) => {
    moveTriggerToTriggerModel(triggerId, targetFolderId, targetId, before);
    useEditorStore.getState().commit((m) => folders.orderMapTriggers(m as never));
    folders.syncEditorMetaToMap();
    const s = get();
    set({ version: s.version + 1 });
    syncFolders(set);
  },

  addNode: (kind, op, target, groupUid) => {
    const def = defOf(kind, op);
    if (!def) return;
    const node = model.newNode(op, kind);
    const s = get();
    if (target === 'group' && groupUid !== undefined) {
      const parent = findNodeByUid(groupUid);
      if (!parent) return;
      const check = canDropNode('group', { uid: node.uid, kind }, parent as never, (uid, group) =>
        model.isAncestor(uid, group as never),
      );
      if (!check.ok) {
        set({ hint: check.reason || '不能放入该条件组', hintError: true });
        return;
      }
      parent.children.push(node);
    } else if (target === 'cond') {
      s.cond.push(node);
    } else if (target === 'eff') {
      s.eff.push(node);
    } else {
      s.free.push(node);
    }
    set({ version: s.version + 1, hint: '', hintError: false });
  },
  removeNode: (uid) => {
    const found = model.findEntry(uid) as { node: TriggerDraftNode; list: TriggerDraftNode[]; index: number } | null;
    if (!found) return;
    found.list.splice(found.index, 1);
    for (const child of found.node.children || []) get().free.push(child);
    const s = get();
    set({ version: s.version + 1 });
  },
  moveNode: (uid, target, index, groupUid) => {
    const found = model.findEntry(uid) as { node: TriggerDraftNode; list: TriggerDraftNode[]; index: number } | null;
    if (!found) return;
    const s = get();
    let group: TriggerDraftNode | null = null;
    if (target === 'group' && groupUid !== undefined) group = findNodeByUid(groupUid);
    const check = canDropNode(target, { uid: found.node.uid, kind: found.node.kind }, group as never, (u, g) =>
      model.isAncestor(u, g as never),
    );
    if (!check.ok) {
      set({ hint: check.reason || '不能放入该区域', hintError: true });
      return;
    }
    found.list.splice(found.index, 1);
    if (target === 'group' && group) {
      group.children.splice(Math.max(0, Math.min(index, group.children.length)), 0, found.node);
    } else {
      const list = target === 'cond' ? s.cond : target === 'eff' ? s.eff : s.free;
      list.splice(Math.max(0, Math.min(index, list.length)), 0, found.node);
    }
    set({ version: s.version + 1, hint: '', hintError: false });
  },
  updateNode: (uid, fn) => {
    const node = findNodeByUid(uid);
    if (!node) return;
    fn(node);
    const s = get();
    set({ version: s.version + 1 });
  },
  updateParam: (uid, key, value) => {
    const node = findNodeByUid(uid);
    if (!node) return;
    node.params[key] = value;
    const def = defOfOp(node.op);
    const param = def?.params?.find((p) => p.key === key);
    if (param?.patch) node.patchKey = key;
    const s = get();
    set({ version: s.version + 1 });
  },
  setNodeRef: (uid, key, comp) => {
    const node = findNodeByUid(uid);
    if (!node) return;
    node.refs = node.refs || {};
    if (comp) node.refs[key] = comp;
    else delete node.refs[key];
    const s = get();
    set({ version: s.version + 1 });
  },
  setChoiceOptions: (uid, options) => {
    const node = findNodeByUid(uid);
    if (!node) return;
    node.choiceOptions = options;
    const s = get();
    set({ version: s.version + 1 });
  },
  setEditingMeta: (partial) => {
    const s = get();
    if (!s.editing) return;
    set({ editing: { ...s.editing, ...partial }, version: s.version + 1 });
  },

  openValueDialog: (uid, key) => set({ dialog: { type: 'value', uid, key } }),
  openSpecialValueDialog: (uid, key, kind) => set({ dialog: { type: 'value', uid, key, special: true, specialKind: kind } }),
  setSpecialValue: (uid, key, comp) => {
    const node = findNodeByUid(uid);
    if (!node) return;
    node.specialValues = node.specialValues || {};
    if (comp) {
      node.specialValues[key] = comp;
      node.params.value_mode = 'gamestate';
    } else {
      delete node.specialValues[key];
      node.params.value_mode = 'literal';
      delete node.params[`${key}_ref`];
    }
    const s = get();
    set({ version: s.version + 1 });
  },
  takeFreeValueSpecial: (index, uid, key, kind) => {
    const s = get();
    const comp = s.freeValues[index];
    if (!comp) return false;
    const node = findNodeByUid(uid);
    if (!node) return false;
    const map = currentMap();
    const ctx = mapStateCtx(map as never, model.collectTextIds, model.collectVarIds);
    const data = {
      statePathDefs: () => StatePaths.DEFS,
      stateKindOk: (stateKind: string, targetKind: string) => paramsHelper.refStateKindOk(stateKind, targetKind),
      filterType: (k: string) => paramsHelper.refFilterType(k),
      isListKind: (k: string) => paramsHelper.isListRefKind(k),
      vars: () => [...model.collectVarIds()],
      defaultArg: (k: string) => defaultPathArg(k, ctx as never),
    };
    if (!ValueModel.canUse(comp, kind, { depth: 0, allowAny: false, allowList: false, allowed: null }, data)) return false;
    node.specialValues = node.specialValues || {};
    node.specialValues[key] = JSON.parse(JSON.stringify(comp));
    node.params.value_mode = 'gamestate';
    s.freeValues.splice(index, 1);
    set({ freeValues: [...s.freeValues], version: s.version + 1 });
    return true;
  },
  openFreeValueDialog: (index) => set({ dialog: { type: 'freeValue', index } }),
  addFreeValue: (mode) => {
    const s = get();
    s.freeValues.push({ mode });
    set({ freeValues: [...s.freeValues], version: s.version + 1, dialog: { type: 'freeValue', index: s.freeValues.length - 1 } });
  },
  updateFreeValue: (index, comp) => {
    const s = get();
    if (index < 0 || index >= s.freeValues.length) return;
    s.freeValues[index] = comp;
    set({ freeValues: [...s.freeValues], version: s.version + 1 });
  },
  removeFreeValue: (index) => {
    const s = get();
    s.freeValues.splice(index, 1);
    set({ freeValues: [...s.freeValues], version: s.version + 1 });
  },
  takeFreeValue: (index, uid, key) => {
    const s = get();
    const comp = s.freeValues[index];
    if (!comp) return false;
    const node = findNodeByUid(uid);
    if (!node) return false;
    const def = defOfOp(node.op);
    const param = def?.params?.find((p) => p.key === key);
    const kind = param ? paramsHelper.refKindOf(node, param) : null;
    if (!param || !kind) return false;
    const map = currentMap();
    const ctx = mapStateCtx(map as never, model.collectTextIds, model.collectVarIds);
    const data = {
      statePathDefs: () => StatePaths.DEFS,
      stateKindOk: (stateKind: string, targetKind: string) => {
        const target = paramsHelper.isListRefKind(targetKind)
          ? paramsHelper.refFilterType(targetKind)
          : targetKind;
        return target ? paramsHelper.refStateKindOk(stateKind, target) : false;
      },
      filterType: (k: string) => paramsHelper.refFilterType(k),
      isListKind: (k: string) => paramsHelper.isListRefKind(k),
      conditionCandidates: (type: string) => build.conditionCandidates(type),
      conditionTypeOf: (cid: string) => {
        const n = build.collectEditorConditions().find((x: any) => x.cid === cid);
        return n ? build.editorConditionFilterType(n) : null;
      },
      vars: () => [...model.collectVarIds()],
      defaultArg: (k: string) => defaultPathArg(k, ctx as never),
    };
    if (!ValueModel.canUse(comp, kind, { depth: 0, allowAny: param.any, allowList: true, allowed: null }, data)) {
      return false;
    }
    node.refs = node.refs || {};
    node.refs[key] = JSON.parse(JSON.stringify(comp));
    s.freeValues.splice(index, 1);
    set({ freeValues: [...s.freeValues], version: s.version + 1 });
    return true;
  },
  openTextDialog: (uid, key) => set({ dialog: { type: 'text', uid, key } }),
  openOrderDialog: (uid, key) => set({ dialog: { type: 'order', uid, key } }),
  closeDialog: () => set({ dialog: null }),
  setCtxMenu: (ctxMenu) => set({ ctxMenu }),

  armPick: (kind, label, onValue, anchor) => {
    const rule = ruleOf(kind);
    if (rule.tab) useEditorStore.getState().setActiveTab(rule.tab);
    const s = get();
    set({
      pick: { kind, label, onValue, anchor },
      hint: rule.zone === 'none' ? '' : `点击${label}填充参数；可继续点击修改，点其他位置取消。`,
      hintError: false,
      version: s.version + 1,
    });
  },
  cancelPick: () => {
    const s = get();
    set({ pick: null, hint: s.editing ? `正在编辑「${s.editing.id}」` : '', hintError: false, version: s.version + 1 });
  },
  handleBoardClick: (index) => {
    const pick = get().pick;
    if (!pick) return;
    const map = currentMap();
    const tile = map?.battlefield[index];
    const value = boardPickValue(pick.kind, tile as never, index);
    if (value === null) {
      get().cancelPick();
      return;
    }
    pick.onValue(value);
    get().bump();
  },
  handlePlayerPick: (seat) => {
    const pick = get().pick;
    if (!pick || pick.kind !== 'list.force') return;
    pick.onValue(seat);
    get().bump();
  },
  handleTriggerPick: (triggerId) => {
    const pick = get().pick;
    if (!pick) return;
    if (pick.kind === 'list.trigger') {
      pick.onValue(triggerId);
      get().bump();
      return;
    }
    if (pick.kind === 'list.text') {
      const items = triggerTexts(triggerId);
      if (!items.length) {
        get().setHint('该触发器没有显示文本', true);
        return;
      }
      if (items.length === 1) {
        pick.onValue(items[0].id);
        get().bump();
      } else {
        const onValue = pick.onValue;
        set({
          pick: null,
          dialog: {
            type: 'pickText',
            title: '选择文本',
            items,
            onPick: (id) => onValue(id),
          },
        });
      }
      return;
    }
    if (pick.kind === 'list.var') {
      const items = triggerVars(triggerId);
      if (!items.length) {
        get().setHint('该触发器没有数字变量', true);
        return;
      }
      if (items.length === 1) {
        pick.onValue(items[0].id);
        get().bump();
      } else {
        const onValue = pick.onValue;
        set({
          pick: null,
          dialog: {
            type: 'pickText',
            title: '选择数字变量',
            items,
            onPick: (id) => onValue(id),
          },
        });
      }
    }
  },
  pickText: (id) => {
    const dialog = get().dialog;
    if (dialog?.type === 'pickText') {
      dialog.onPick(id);
      set({ dialog: null });
      get().bump();
    }
  },
}));

export const triggerRuntime = { model, build, folders, paramsHelper };

export function getDraftNode(uid: number): TriggerDraftNode | null {
  return findNodeByUid(uid);
}

export function getTriggerTexts(triggerId: string) {
  return triggerTexts(triggerId);
}

export function getTriggerVars(triggerId: string) {
  return triggerVars(triggerId);
}
