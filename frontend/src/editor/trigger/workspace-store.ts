// 新触发器编辑器的 React 状态：草稿、文件夹、吸附、对话框。
// 构建/校验/文件夹/值组件全部调用 legacy 下已抽出的纯模块，不重写判定。
import { create } from 'zustand';
import { defOf } from '../legacy/catalog';
import { createTriggerBuild } from '../legacy/trigger-build';
import { createTriggerFolders } from '../legacy/trigger-folders';
import { createTriggerModel, type TriggerDraftNode } from '../legacy/trigger-model';
import { createTriggerParamHelpers } from '../legacy/trigger-params';
import * as ValueModel from '../legacy/trigger-value-model';
import StatePaths from '../legacy/statepaths';
import { useEditorStore } from '../store/editorStore';
import { defaultPathArg, mapStateCtx, patchDefaultValue, patchParamsOf, relaxedBuildCtx, specialComponentPath, specialPathComponent } from './helpers';
import { boardPickValue, ruleOf, type PickKind } from './pick-rules';
import { canDropNode } from './dnd';

const PHASES = ['PREPARE', 'ACTION', 'ADD_POINT', 'END'];
// 内置 + 自定义槽位（64..255）；具体是否已引用由地图校验兜底
const TERRAINS = [0, 1, 3, 4, 5, ...Array.from({ length: 192 }, (_, i) => 64 + i)];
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
  | { type: 'text'; uid: number; key: string }
  | { type: 'order'; uid: number; key: string }
  | { type: 'pickText'; title: string; items: Array<{ id: string; label: string }>; onPick: (id: string) => void }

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
    if (Array.isArray(o.then)) o.then.forEach(walk);
    if (Array.isArray(o.else)) o.else.forEach(walk);
    if (o.item) walk(o.item);
    if (o.args && typeof o.args === 'object') Object.values(o.args).forEach(walk);
    if (o.refs && typeof o.refs === 'object') {
      for (const ref of Object.values(o.refs)) {
        if (ref && typeof ref === 'object' && 'condition' in (ref as Record<string, unknown>)) {
          walk((ref as Record<string, unknown>).condition);
        }
      }
    }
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

export type BoolEditorOwner =
  | { kind: 'node'; uid: number; key: string }
  | { kind: 'free'; index: number }
  | { kind: 'root' };

export interface BoolEditorState {
  owner: BoolEditorOwner;
  comp: Record<string, unknown>;
  /** boolCond 打开时创建的临时内联条件根 */
  rootUid?: number;
}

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
  /** 内联条件编辑期的临时根节点；不参与 submit 序列化 */
  inline: TriggerDraftNode[];
  boolEditor: BoolEditorState | null;
  openBoolEditor: (owner: BoolEditorOwner, comp: Record<string, unknown>) => void;
  closeBoolEditor: () => void;
  commitBoolEditor: (comp: Record<string, unknown>) => void;
  buildInlineCondition: (root: TriggerDraftNode) => Record<string, unknown>;
  pick: PickState | null;
  dialog: DialogState | null;
  ctxMenu: { x: number; y: number; triggerId?: string; nodeUid?: number } | null;
  hint: string;
  hintError: boolean;
  /** 提交失败时出错的组件 cid（用于红色轮廓定位） */
  errorCid: string | null;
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
  addNode: (
    kind: 'condition' | 'effect',
    op: string,
    target: 'cond' | 'eff' | 'free' | 'group' | 'ifThen' | 'ifElse',
    groupUid?: number,
  ) => void;
  removeNode: (uid: number) => void;
  copyNode: (uid: number) => void;
  moveNode: (
    uid: number,
    target: 'cond' | 'eff' | 'free' | 'group' | 'ifThen' | 'ifElse',
    index: number,
    groupUid?: number,
  ) => void;
  updateNode: (uid: number, fn: (node: TriggerDraftNode) => void) => void;
  updateParam: (uid: number, key: string, value: string) => void;
  setPatchKey: (uid: number, key: string) => void;
  setNodeRef: (uid: number, key: string, comp: Record<string, unknown> | undefined) => void;
  setChoiceOptions: (uid: number, options: string[]) => void;
  addFreeValue: (comp: Record<string, unknown>) => void;
  updateFreeValue: (index: number, comp: Record<string, unknown>) => void;
  duplicateFreeValue: (index: number) => void;
  removeFreeValue: (index: number) => void;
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

function firedCountsPath(id: string): string {
  return `gamestate.triggerRuntime.firedCounts.${id}`;
}

function replaceTriggerTextRefs(text: unknown, oldId: string, newId: string): string {
  return String(text ?? '')
    .split(`{${firedCountsPath(oldId)}}`)
    .join(`{${firedCountsPath(newId)}}`);
}

function renameConditionRefs(
  cond: Record<string, any> | null | undefined,
  oldId: string,
  newId: string,
): void {
  if (!cond || typeof cond !== 'object') return;
  if ((cond.op === 'and' || cond.op === 'or') && Array.isArray(cond.items)) {
    cond.items.forEach((item: Record<string, any>) => renameConditionRefs(item, oldId, newId));
  } else if (cond.op === 'not') {
    renameConditionRefs(cond.item, oldId, newId);
  } else if (cond.op === 'if') {
    renameConditionRefs(cond.then, oldId, newId);
    if (cond.else) renameConditionRefs(cond.else, oldId, newId);
  }
  for (const ref of Object.values(cond.refs || {})) {
    const r = ref as Record<string, any>;
    if (r && typeof r === 'object' && r.condition) renameConditionRefs(r.condition, oldId, newId);
  }
  if (cond.op === 'trigger_fired' && cond.trigger_id === oldId) {
    cond.trigger_id = newId;
  } else if (cond.op === 'state_assert' && cond.path === firedCountsPath(oldId)) {
    cond.path = firedCountsPath(newId);
  }
}

function renameEffectRefs(
  effect: Record<string, any> | null | undefined,
  oldId: string,
  newId: string,
): void {
  if (!effect || typeof effect !== 'object') return;
  if (effect.op === 'show_text' && typeof effect.text === 'string') {
    effect.text = replaceTriggerTextRefs(effect.text, oldId, newId);
  }
  if (effect.op === 'if') {
    for (const child of effect.then || []) renameEffectRefs(child, oldId, newId);
    for (const child of effect.else || []) renameEffectRefs(child, oldId, newId);
  }
  for (const ref of Object.values(effect.refs || {})) {
    const r = ref as Record<string, any>;
    if (r && typeof r === 'object' && r.condition) renameConditionRefs(r.condition, oldId, newId);
  }
}

function renameDraftNodeRefs(node: TriggerDraftNode | null | undefined, oldId: string, newId: string): void {
  if (!node) return;
  for (const child of node.children || []) renameDraftNodeRefs(child, oldId, newId);
  for (const child of node.elseChildren || []) renameDraftNodeRefs(child, oldId, newId);
  for (const ref of Object.values(node.refs || {})) {
    const r = ref as Record<string, any>;
    if (r && typeof r === 'object' && r.condition) renameConditionRefs(r.condition, oldId, newId);
  }
  const p = node.params;
  if (!p) return;
  if (node.op === 'trigger_fired' && p.trigger_id === oldId) {
    p.trigger_id = newId;
  } else if (node.op === 'state_assert' && p.path === firedCountsPath(oldId)) {
    p.path = firedCountsPath(newId);
  } else if (node.op === 'show_text' && typeof p.text === 'string') {
    p.text = replaceTriggerTextRefs(p.text, oldId, newId);
  }
}

function bumpIdSuffix(value: unknown): string {
  const v = String(value ?? '');
  return v ? `${v}1` : v;
}

function bumpPathId(path: string): string {
  const parsed = StatePaths.parse(path || '');
  if (!parsed) return path;
  const args: Record<string, string> = { ...parsed.args };
  let changed = false;
  for (const p of parsed.def.params) {
    if (p === 'trigger' || p === 'text' || p === 'var') {
      args[p] = bumpIdSuffix(args[p]);
      changed = true;
    }
  }
  return changed ? StatePaths.fill(parsed.def.template, args) : path;
}

function bumpNodeIds(node: TriggerDraftNode, recurse = true): void {
  const p = node.params;
  if (p) {
    for (const key of ['trigger_id', 'text_id', 'var_id']) {
      const v = p[key];
      if (typeof v === 'string' && v && !(key === 'trigger_id' && v === 'any')) {
        p[key] = bumpIdSuffix(v);
      }
    }
    for (const key of ['path', 'value_ref', 'init_ref', 'param_ref']) {
      const v = p[key];
      if (typeof v === 'string' && v) p[key] = bumpPathId(v);
    }
  }
  for (const [key, raw] of Object.entries(node.filterArgs || {})) {
    const arg = raw as Record<string, any>;
    if (arg?.mode === 'literal' && ['trigger', 'text', 'var'].includes(key)) {
      arg.value = bumpIdSuffix(arg.value);
    } else if (arg?.mode === 'state' && arg.path) {
      arg.path = bumpPathId(String(arg.path));
    }
  }
  for (const raw of Object.values(node.refs || {})) {
    const ref = raw as Record<string, any>;
    if (ref?.mode !== 'condition' && ref?.path) ref.path = bumpPathId(String(ref.path));
  }
  for (const child of node.children || []) if (recurse) bumpNodeIds(child);
  for (const child of node.elseChildren || []) if (recurse) bumpNodeIds(child);
}

function cloneValue<T>(value: T): T {
  if (value === undefined) return value;
  return JSON.parse(JSON.stringify(value)) as T;
}

function cloneNodeDeep(node: TriggerDraftNode, cidRemap: Map<string, string>): TriggerDraftNode {
  const copy: TriggerDraftNode = {
    uid: nextUid(),
    cid: nextCid(),
    kind: node.kind,
    op: node.op,
    params: { ...(node.params || {}) },
    children: [],
  };
  if (node.cid) cidRemap.set(node.cid, copy.cid);
  if (node.refs) {
    copy.refs = Object.fromEntries(
      Object.entries(node.refs).map(([k, v]) => [k, cloneValue(v)]),
    );
  }
  if (node.filterArgs) {
    copy.filterArgs = Object.fromEntries(
      Object.entries(node.filterArgs).map(([k, v]) => [k, cloneValue(v)]),
    );
  }
  if (node.specialValues) {
    copy.specialValues = Object.fromEntries(
      Object.entries(node.specialValues).map(([k, v]) => [k, cloneValue(v)]),
    );
  }
  if (Array.isArray(node.choiceOptions)) copy.choiceOptions = node.choiceOptions.map(String);
  if (node.patchKey) copy.patchKey = node.patchKey;
  if (node.textIdOrigin) copy.textIdOrigin = node.textIdOrigin;
  copy.children = (node.children || []).map((child) => cloneNodeDeep(child, cidRemap));
  copy.elseChildren = (node.elseChildren || []).map((child) => cloneNodeDeep(child, cidRemap));
  bumpNodeIds(copy, false);
  if (copy.refs) {
    for (const ref of Object.values(copy.refs)) {
      const r = ref as Record<string, any>;
      if (r && r.mode === 'boolCond') delete r.rootUid;
    }
  }
  if (copy.op === 'show_text' || copy.op === 'show_choice_text') {
    copy.textIdOrigin = String(copy.params.text_id ?? '');
  }
  return copy;
}

/** 复制 B 值组件时重映射其内联条件 DSL 里的 cid，避免 cid 冲突 */
function remapConditionDslCids(cond: Record<string, any>, cidRemap: Map<string, string>): void {
  if (!cond || typeof cond !== 'object') return;
  if (typeof cond.cid === 'string' && cond.cid) {
    let next = cidRemap.get(cond.cid);
    if (!next) {
      next = nextCid();
      cidRemap.set(cond.cid, next);
    }
    cond.cid = next;
  }
  if ((cond.op === 'and' || cond.op === 'or') && Array.isArray(cond.items)) {
    for (const item of cond.items) remapConditionDslCids(item, cidRemap);
  } else if (cond.op === 'not') {
    remapConditionDslCids(cond.item, cidRemap);
  } else if (cond.op === 'if') {
    remapConditionDslCids(cond.then, cidRemap);
    if (cond.else) remapConditionDslCids(cond.else, cidRemap);
  }
  for (const ref of Object.values(cond.refs || {})) {
    const r = ref as Record<string, any>;
    if (!r || typeof r !== 'object') continue;
    if (typeof r.ref_bool === 'string' && cidRemap.has(r.ref_bool)) {
      r.ref_bool = cidRemap.get(r.ref_bool);
    }
    if (typeof r.ref === 'string' && cidRemap.has(r.ref)) {
      r.ref = cidRemap.get(r.ref);
    }
    if (r.condition) remapConditionDslCids(r.condition, cidRemap);
  }
  if (cond.op === 'state_assert' && cond.args && typeof cond.args === 'object') {
    for (const arg of Object.values(cond.args)) {
      const a = arg as Record<string, any>;
      if (a && typeof a === 'object' && a.condition) remapConditionDslCids(a.condition, cidRemap);
    }
  }
}

function remapNodeCidRefs(node: TriggerDraftNode, cidRemap: Map<string, string>): void {
  for (const raw of Object.values(node.refs || {})) {
    const ref = raw as Record<string, any>;
    if (!ref || typeof ref !== 'object') continue;
    if (ref.mode === 'condition' && cidRemap.has(ref.cid)) ref.cid = cidRemap.get(ref.cid);
    if (ref.mode === 'boolRef' && cidRemap.has(ref.cid)) ref.cid = cidRemap.get(ref.cid);
    if (ref.mode === 'boolCond' && ref.dsl) remapConditionDslCids(ref.dsl, cidRemap);
  }
  for (const raw of Object.values(node.filterArgs || {})) {
    const arg = raw as Record<string, any>;
    if (arg?.mode === 'condition' && cidRemap.has(arg.cid)) arg.cid = cidRemap.get(arg.cid);
    if (arg?.mode === 'boolRef' && cidRemap.has(arg.cid)) arg.cid = cidRemap.get(arg.cid);
    if (arg?.mode === 'boolCond' && arg.dsl) remapConditionDslCids(arg.dsl, cidRemap);
  }
  (node.children || []).forEach((child) => remapNodeCidRefs(child, cidRemap));
  (node.elseChildren || []).forEach((child) => remapNodeCidRefs(child, cidRemap));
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
  inline: [],
  boolEditor: null,
  pick: null,
  dialog: null,
  ctxMenu: null,
  hint: '',
  hintError: false,
  errorCid: null,

  bump: () => set((s) => ({ version: s.version + 1 })),
  setHint: (text, isError = false) => set({ hint: text, hintError: isError }),

  openBoolEditor: (owner, comp) => {
    if (get().boolEditor) {
      set({ hint: '请先关闭当前布尔值编辑器', hintError: true });
      return;
    }
    if (comp.mode === 'boolRef') {
      set({ boolEditor: { owner, comp: cloneValue(comp) }, version: get().version + 1 });
      return;
    }
    if (comp.mode !== 'boolCond') return;
    const dsl =
      comp.dsl && typeof comp.dsl === 'object'
        ? (comp.dsl as Record<string, unknown>)
        : { op: 'state_assert', path: 'gamestate.finished', cmp: '=', value: true };
    const root = model.dslToNode(
      dsl.op === 'and' ? dsl : { op: 'and', items: [dsl] },
      'condition',
    );
    set({
      inline: [...get().inline, root],
      boolEditor: { owner, comp: cloneValue(comp), rootUid: root.uid },
      version: get().version + 1,
    });
  },
  closeBoolEditor: () => {
    const ed = get().boolEditor;
    if (!ed) return;
    set({
      inline:
        ed.rootUid !== undefined
          ? get().inline.filter((node) => node.uid !== ed.rootUid)
          : get().inline,
      boolEditor: null,
      version: get().version + 1,
    });
  },
  commitBoolEditor: (comp) => {
    const ed = get().boolEditor;
    if (!ed) return;
    const next = cloneValue(comp);
    if (ed.owner.kind === 'node') {
      get().setNodeRef(ed.owner.uid, ed.owner.key, next);
    } else if (ed.owner.kind === 'free') {
      get().updateFreeValue(ed.owner.index, next);
    }
    set({
      inline:
        ed.rootUid !== undefined
          ? get().inline.filter((node) => node.uid !== ed.rootUid)
          : get().inline,
      boolEditor: null,
      version: get().version + 1,
    });
  },
  buildInlineCondition: (root) => {
    const map = currentMap();
    const ctx = map ? build.ctxOf(map as never) : relaxedBuildCtx();
    let dsl = build.buildCondition(root, ctx as never) as Record<string, unknown>;
    if (dsl && dsl.op === 'and' && Array.isArray(dsl.items) && dsl.items.length === 1) {
      dsl = dsl.items[0] as Record<string, unknown>;
    }
    return dsl;
  },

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
      inline: [],
      boolEditor: null,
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
      inline: [],
      boolEditor: null,
      pick: null,
      hint: `正在编辑「${id}」`,
      hintError: false,
      errorCid: null,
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
    const cond = [model.dslToNode(src.when, 'condition')];
    const eff = ((src.effects || []) as unknown[]).map((e) => model.dslToNode(e, 'effect'));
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
      inline: [],
      boolEditor: null,
      pick: null,
      hint: `正在编辑「${id}」`,
      hintError: false,
      errorCid: null,
      version: s.version + 1,
    });
    useEditorStore.getState().setTool('script');
  },

  cancelEdit: () => {
    const s = get();
    set({ editing: null, cond: [], eff: [], free: [], freeValues: [], inline: [], boolEditor: null, pick: null, hint: '', errorCid: null, version: s.version + 1 });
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
        m.trigger_schema_version = 4;
      });
      if (editing.isNew && folderId) folders.assignTriggerToFolder(editing.id, folderId);
      folders.syncEditorMetaToMap();
      set({
        editing: null,
        cond: [],
        eff: [],
        free: [],
        freeValues: [],
        inline: [],
        boolEditor: null,
        pick: null,
        hint: `已提交触发器「${editing.id}」`,
        hintError: false,
        errorCid: null,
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
      const err = e as Error & { cid?: string };
      const msg = err instanceof Error ? err.message : String(e);
      set({ hint: msg, hintError: true, errorCid: err.cid ?? null, version: s.version + 1 });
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
    if (id === oldId) return true;
    if ((map.triggers || []).some((t) => t.id === id)) {
      get().setHint(`触发器「${id}」已存在`, true);
      return false;
    }
    const current = get();
    if (current.editing?.isNew && current.editing.id === id) {
      get().setHint(`「${id}」正被当前新建触发器使用`, true);
      return false;
    }
    useEditorStore.getState().commit((m) => {
      const t = (m.triggers || []).find((x) => x.id === oldId);
      if (t) t.id = id;
      for (const trigger of m.triggers || []) {
        renameConditionRefs(trigger.when as unknown as Record<string, any>, oldId, id);
        for (const effect of trigger.effects || []) {
          renameEffectRefs(effect as unknown as Record<string, any>, oldId, id);
        }
      }
    });
    folders.renameTriggerInFolders(oldId, id);
    folders.syncEditorMetaToMap();
    const s = get();
    [...s.cond, ...s.eff, ...s.free].forEach((node) => renameDraftNodeRefs(node, oldId, id));
    set({
      ...(s.editing?.id === oldId
        ? {
            editing: {
              ...s.editing,
              id,
              src: s.editing.src ? { ...s.editing.src, id } : s.editing.src,
            },
          }
        : {}),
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
    if (target === 'group' || target === 'ifThen' || target === 'ifElse') {
      const parent = groupUid !== undefined ? findNodeByUid(groupUid) : null;
      if (!parent) return;
      const check = canDropNode(target, { uid: node.uid, kind }, parent as never, (uid, group) =>
        model.isAncestor(uid, group as never),
      );
      if (!check.ok) {
        set({ hint: check.reason || '不能放入该区域', hintError: true });
        return;
      }
      if (target === 'ifElse') {
        parent.elseChildren = parent.elseChildren || [];
        parent.elseChildren.push(node);
      } else {
        parent.children.push(node);
      }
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
    for (const child of found.node.elseChildren || []) get().free.push(child);
    const s = get();
    set({ version: s.version + 1 });
  },
  copyNode: (uid) => {
    const found = model.findEntry(uid) as { node: TriggerDraftNode; list: TriggerDraftNode[]; index: number } | null;
    if (!found) return;
    const cidRemap = new Map<string, string>();
    const copy = cloneNodeDeep(found.node, cidRemap);
    remapNodeCidRefs(copy, cidRemap);
    found.list.splice(found.index + 1, 0, copy);
    const s = get();
    set({ version: s.version + 1, hint: '已复制组件', hintError: false });
  },
  moveNode: (uid, target, index, groupUid) => {
    const found = model.findEntry(uid) as { node: TriggerDraftNode; list: TriggerDraftNode[]; index: number } | null;
    if (!found) return;
    const s = get();
    let group: TriggerDraftNode | null = null;
    if (
      (target === 'group' || target === 'ifThen' || target === 'ifElse') &&
      groupUid !== undefined
    ) {
      group = findNodeByUid(groupUid);
    }
    if (
      (target === 'ifThen' || target === 'ifElse') &&
      group &&
      model.isAncestor(group.uid, found.node as never)
    ) {
      set({ hint: '不能放入自己的子节点', hintError: true });
      return;
    }
    const check = canDropNode(target, { uid: found.node.uid, kind: found.node.kind }, group as never, (u, g) =>
      model.isAncestor(u, g as never),
    );
    if (!check.ok) {
      set({ hint: check.reason || '不能放入该区域', hintError: true });
      return;
    }
    if (target === 'ifElse' && group) group.elseChildren = group.elseChildren || [];
    const targetList =
      target === 'group' && group
        ? group.children
        : target === 'ifThen' && group
          ? group.children
          : target === 'ifElse' && group
            ? group.elseChildren!
            : target === 'cond'
              ? s.cond
              : target === 'eff'
                ? s.eff
                : s.free;
    const sameList = found.list === targetList;
    const insertIndex = sameList && found.index < index ? index - 1 : index;
    found.list.splice(found.index, 1);
    targetList.splice(Math.max(0, Math.min(insertIndex, targetList.length)), 0, found.node);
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
    const def = defOf(node.kind, node.op);
    const param = def?.params?.find((p) => p.key === key);
    if (param?.patch) node.patchKey = key;
    const s = get();
    set({ version: s.version + 1 });
  },
  setPatchKey: (uid, key) => {
    const node = findNodeByUid(uid);
    if (!node) return;
    const def = defOf(node.kind, node.op);
    const patchParams = patchParamsOf(def);
    if (!patchParams.some((p) => p.key === key)) return;
    // 同一时间只改一项：其余 patch 项恢复默认（通常是 unchanged）。
    // 挂在这些项上的值组件不丢弃，连同内嵌组件一起转到游离值区（用户可再拖到别处）。
    const parked: Array<Record<string, unknown>> = [];
    for (const p of patchParams) {
      if (p.key === key) continue;
      const comp = node.refs?.[p.key];
      if (comp && ValueModel.isComponent(comp)) {
        parked.push(JSON.parse(JSON.stringify(comp)) as Record<string, unknown>);
      }
      if (node.refs) delete node.refs[p.key];
      node.params[p.key] = patchDefaultValue(p);
    }
    node.patchKey = key;
    const s = get();
    set({
      version: s.version + 1,
      freeValues: parked.length ? [...s.freeValues, ...parked] : s.freeValues,
    });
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

  addFreeValue: (comp) => {
    const s = get();
    s.freeValues.push(comp);
    set({ freeValues: [...s.freeValues], version: s.version + 1 });
  },
  duplicateFreeValue: (index) => {
    const s = get();
    const comp = s.freeValues[index];
    if (!comp) return;
    const next = [...s.freeValues];
    next.splice(index + 1, 0, JSON.parse(JSON.stringify(comp)) as Record<string, unknown>);
    set({ freeValues: next, version: s.version + 1 });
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
