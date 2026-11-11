// 触发器组合编辑器状态：第一区片段、第二区输入、第三区参数与元信息。
// 复用 legacy 的触发器模型/构建/值组件纯模块；不依赖地图，校验走 relaxed 上下文。
import { create } from 'zustand';
import {
  TRIGGER_COMBO_SCHEMA_VERSION,
  normalizeTriggerComboLogic,
  triggerComboPublishError,
  validateComboComponentName,
  validateComboDescription,
  validateComboInput,
  validateComboName,
  validateComboParams,
} from '@dl/shared';
import type {
  ComboInputSegment,
  ComboKind,
  ComboParam,
  ComboParamMappingEntry,
  ComboParamType,
  TriggerComboLogic,
} from '@dl/shared';
import { defOf, type CatalogParam } from '../legacy/catalog';
import { createTriggerBuild } from '../legacy/trigger-build';
import { createTriggerModel, type TriggerDraftNode } from '../legacy/trigger-model';
import { createTriggerParamHelpers } from '../legacy/trigger-params';
import * as ValueModel from '../legacy/trigger-value-model';
import StatePaths from '../legacy/statepaths';
import {
  defaultPathArg,
  mapStateCtx,
  patchDefaultValue,
  patchParamsOf,
  relaxedBuildCtx,
  specialComponentPath,
  specialPathComponent,
} from '../trigger/helpers';
import { comboParamTypeFitsSlot } from '../trigger/param-types';
import type {
  TriggerWorkspaceRuntime,
  TriggerWorkspaceState,
} from '../trigger/workspace-context';

const PHASES = ['PREPARE', 'ACTION', 'ADD_POINT', 'END'];
const TERRAINS = [0, 1, 3, 4, 5, ...Array.from({ length: 192 }, (_, i) => 64 + i)];
const AI_LEVELS = [1, 2, 3, 255];
const SCREEN_POSITIONS = [
  'top',
  'center',
  'bottom',
  'left',
  'right',
  'top-left',
  'top-right',
  'bottom-left',
  'bottom-right',
];

const TERRAIN_ALIASES = { 虚空: 5, 平原: 0, 海洋: 3, 山地: 4, 据点: 1 };

export interface ComboMeta {
  /** 组合名（素材名，创意工坊展示） */
  name: string;
  /** 地图编辑器里使用的组件名 */
  componentName: string;
  description: string;
}

export interface ComboParamResult {
  ok: boolean;
  error?: string;
  param?: ComboParam;
}

export type ComboSlotRef =
  | { kind: 'nodeParam'; uid: number; key: string }
  | { kind: 'pathArg'; uid: number; key: string }
  | { kind: 'assertValue'; uid: number }
  | { kind: 'valueArg'; key: string };

export interface ExposableSlot {
  ref: ComboSlotRef;
  slotKey: string;
  uid: number;
  cid: string;
  opLabel: string;
  label: string;
  type: ComboParamType;
  current: string;
  exposedParamId: string | null;
}

export interface ComboState extends TriggerWorkspaceState {
  comboKind: ComboKind;
  meta: ComboMeta;
  params: ComboParam[];
  input: ComboInputSegment[];
  rootValue: Record<string, unknown> | null;
  dirty: boolean;
  savedAsset: Record<string, unknown> | null;
  selectedParamId: string | null;
  inputRevision: number;
  setComboKind: (kind: ComboKind, name?: string) => void;
  resetForNew: (kind: ComboKind, name?: string) => void;
  loadFromLogic: (logic: TriggerComboLogic, assetName?: string) => void;
  setMeta: (patch: Partial<ComboMeta>) => void;
  selectParam: (id: string | null) => void;
  setInput: (input: ComboInputSegment[]) => void;
  setRootValue: (comp: Record<string, unknown> | null) => void;
  addParam: (
    name: string,
    type: ComboParamType,
    mapping?: ComboParamMappingEntry[],
  ) => ComboParamResult;
  updateParamDef: (
    id: string,
    patch: { name?: string; type?: ComboParamType },
  ) => ComboParamResult;
  setParamMapping: (id: string, mapping?: ComboParamMappingEntry[]) => ComboParamResult;
  removeParam: (id: string) => ComboParamResult;
  exposeSlot: (ref: ComboSlotRef, name: string) => ComboParamResult;
  unexposeSlot: (ref: ComboSlotRef) => ComboParamResult;
  collectExposableSlots: () => ExposableSlot[];
  getUsedParamCounts: () => Map<string, number>;
  getInputParamIds: () => string[];
  toLogic: () => TriggerComboLogic;
  validateForSave: () => string | null;
  validateForPublish: () => string | null;
  markClean: () => void;
  setSavedAsset: (asset: Record<string, unknown> | null) => void;
}

export interface ComboWorkspace {
  store: any;
  runtime: TriggerWorkspaceRuntime;
}

function deepClone<T>(value: T): T {
  if (value === undefined) return value;
  return JSON.parse(JSON.stringify(value)) as T;
}

function slotKey(ref: ComboSlotRef): string {
  if (ref.kind === 'nodeParam') return `n:${ref.uid}:${ref.key}`;
  if (ref.kind === 'pathArg') return `p:${ref.uid}:${ref.key}`;
  if (ref.kind === 'assertValue') return `a:${ref.uid}`;
  return `g:${ref.key}`;
}

function pathArgType(key: string): ComboParamType | null {
  if (key === 'seat') return 'seat';
  if (key === 'tile') return 'tile';
  if (key === 'trigger') return 'trigger';
  if (key === 'text') return 'textId';
  if (key === 'var') return 'varId';
  return null;
}

function assertKindToParam(kind: string | null | undefined): ComboParamType | null {
  switch (kind) {
    case 'int':
      return 'int';
    case 'bool':
    case 'textVisible':
      return 'bool';
    case 'text':
    case 'intent':
      return 'text';
    case 'phase':
      return 'phase';
    case 'terrain':
      return 'terrain';
    case 'difficulty':
      return 'difficulty';
    case 'seat':
      return 'seat';
    case 'owner':
      return 'owner';
    default:
      return null;
  }
}

function comboTypeOfParam(param: CatalogParam): ComboParamType | null {
  if (param.type === 'flag') return 'int';
  if (param.type === 'text') {
    if (param.key === 'var_id') return 'varId';
    return 'text';
  }
  if (param.type === 'varId') return 'varId';
  if (param.type === 'textId') return 'textId';
  if (param.type === 'force') return 'force';
  switch (param.type) {
    case 'int':
    case 'bool':
    case 'seat':
    case 'owner':
    case 'team':
    case 'tile':
    case 'terrain':
    case 'phase':
    case 'difficulty':
    case 'compare':
    case 'trigger':
      return param.type as ComboParamType;
    default:
      return null;
  }
}

function statePathDefOf(node: TriggerDraftNode) {
  const raw = String(node.params?.path || '');
  return StatePaths.DEFS.find((d) => d.template === raw) || StatePaths.parse(raw)?.def || null;
}

function scanParamIds(
  value: unknown,
  out: Set<string>,
  counts?: Map<string, number>,
): void {
  if (Array.isArray(value)) {
    for (const item of value) scanParamIds(item, out, counts);
    return;
  }
  if (!value || typeof value !== 'object') return;
  const obj = value as Record<string, unknown>;
  if (obj.mode === 'param' && typeof obj.paramId === 'string') {
    out.add(obj.paramId);
    if (counts) counts.set(obj.paramId, (counts.get(obj.paramId) ?? 0) + 1);
  }
  if (typeof obj.param === 'string') {
    out.add(obj.param);
    if (counts) counts.set(obj.param, (counts.get(obj.param) ?? 0) + 1);
  }
  for (const child of Object.values(obj)) scanParamIds(child, out, counts);
}

export function createComboWorkspace(): ComboWorkspace {
  let uidSeq = 1;
  let cidSeq = 1;
  const usedCids = new Set<string>();

  const nextUid = (): number => {
    const id = uidSeq;
    uidSeq += 1;
    return id;
  };
  const nextCid = (): string => {
    let cid = '';
    do {
      cid = `c${cidSeq}`;
      cidSeq += 1;
    } while (usedCids.has(cid));
    usedCids.add(cid);
    return cid;
  };
  const registerCid = (cid: unknown): void => {
    if (typeof cid === 'string' && cid) usedCids.add(cid);
  };

  let runtime: TriggerWorkspaceRuntime | null = null;

  const store = create<ComboState>((set, get) => {
    const paramsHelper = createTriggerParamHelpers({
      PHASES,
      TERRAINS,
      TERRAIN_ALIASES,
      SCREEN_POSITIONS,
      AI_LEVELS,
    });

    const model = createTriggerModel({
      getState: () => get() as never,
      getMap: () => null,
      nextUid,
      nextCid,
      registerCid,
      patchParamsOf,
      patchDefaultValue,
      specialPathComponent,
    });

    const mapCtx = () => mapStateCtx(null, model.collectTextIds, model.collectVarIds);

    const build = createTriggerBuild({
      getState: () => get() as never,
      getMap: () => null,
      convertParam: paramsHelper.convertParam,
      refKindOf: paramsHelper.refKindOf,
      refFilterType: paramsHelper.refFilterType,
      isListRefKind: paramsHelper.isListRefKind,
      refStateKindOk: paramsHelper.refStateKindOk,
      pathArgFilterType: paramsHelper.pathArgFilterType,
      mapStateCtx: mapCtx as never,
      defaultPathArg,
      specialPathComponent,
      specialComponentPath: (comp: unknown) =>
        specialComponentPath(comp, {
          defaultArg: (kind: string) => defaultPathArg(kind, mapCtx() as never),
        }),
      findTextDefinition: model.findTextDefinition,
      findChoiceTextDefinition: model.findChoiceTextDefinition,
      encodePlacement: model.encodePlacement,
      collectTextIds: model.collectTextIds,
      collectVarIds: model.collectVarIds,
      paramTypeOk: (paramId: string, kind: string) => {
        const param = get().params.find((p) => p.id === paramId);
        return !!param && comboParamTypeFitsSlot(param.type, kind);
      },
      PHASES,
      TERRAINS,
      AI_LEVELS,
    });

    runtime = { model, build, paramsHelper };

    function resetCidsForFragment(fragment: unknown): void {
      uidSeq = 1;
      cidSeq = 1;
      usedCids.clear();
      const walk = (nodes: unknown): void => {
        if (!Array.isArray(nodes)) return;
        for (const raw of nodes) {
          if (!raw || typeof raw !== 'object') continue;
          const node = raw as Record<string, unknown>;
          if (typeof node.cid === 'string' && node.cid) usedCids.add(node.cid);
          if (typeof node.uid === 'number' && Number.isInteger(node.uid)) {
            uidSeq = Math.max(uidSeq, node.uid + 1);
          }
          walk(node.children);
          walk(node.elseChildren as never);
          for (const ref of Object.values((node.refs as Record<string, unknown>) || {})) {
            const r = ref as Record<string, unknown>;
            if (r && typeof r === 'object' && r.mode === 'boolCond' && r.dsl) walkAny(r.dsl);
          }
        }
      };
      function walkAny(value: unknown): void {
        if (!value || typeof value !== 'object') return;
        if (Array.isArray(value)) {
          for (const item of value) walkAny(item);
          return;
        }
        const o = value as Record<string, unknown>;
        if (typeof o.cid === 'string' && o.cid) usedCids.add(o.cid);
        for (const item of Object.values(o)) walkAny(item);
      }
      if (fragment && typeof fragment === 'object') {
        walk((fragment as Record<string, unknown>).nodes);
        const rootValue = (fragment as Record<string, unknown>).value;
        if (rootValue && typeof rootValue === 'object') walkAny(rootValue);
      }
    }

    function findNode(uid: number): TriggerDraftNode | null {
      const found = model.findEntry(uid) as { node: TriggerDraftNode } | null;
      return found?.node ?? null;
    }

    function bump(): void {
      set({ version: get().version + 1 });
    }
    function touch(): void {
      set({ version: get().version + 1, dirty: true });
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
          Object.entries(node.refs).map(([k, v]) => [k, deepClone(v)]),
        );
      }
      if (node.filterArgs) {
        copy.filterArgs = Object.fromEntries(
          Object.entries(node.filterArgs).map(([k, v]) => [k, deepClone(v)]),
        );
      }
      if (node.specialValues) {
        copy.specialValues = Object.fromEntries(
          Object.entries(node.specialValues).map(([k, v]) => [k, deepClone(v)]),
        );
      }
      if (Array.isArray(node.choiceOptions)) copy.choiceOptions = node.choiceOptions.map(String);
      if (node.patchKey) copy.patchKey = node.patchKey;
      if (node.textIdOrigin) copy.textIdOrigin = node.textIdOrigin;
      copy.children = (node.children || []).map((child) => cloneNodeDeep(child, cidRemap));
      copy.elseChildren = (node.elseChildren || []).map((child) => cloneNodeDeep(child, cidRemap));
      bumpNodeIds(copy, false);
      if (copy.op === 'show_text' || copy.op === 'show_choice_text') {
        copy.textIdOrigin = String(copy.params.text_id ?? '');
      }
      return copy;
    }
    function remapNodeCidRefs(node: TriggerDraftNode, cidRemap: Map<string, string>): void {
      for (const raw of Object.values(node.refs || {})) {
        const ref = raw as Record<string, any>;
        if (!ref || typeof ref !== 'object') continue;
        if (ref.mode === 'condition' && cidRemap.has(ref.cid)) ref.cid = cidRemap.get(ref.cid);
        if (ref.mode === 'boolRef' && cidRemap.has(ref.cid)) ref.cid = cidRemap.get(ref.cid);
        if (ref.mode === 'boolCond' && ref.dsl) remapDslCids(ref.dsl, cidRemap);
      }
      for (const raw of Object.values(node.filterArgs || {})) {
        const arg = raw as Record<string, any>;
        if (arg?.mode === 'condition' && cidRemap.has(arg.cid)) arg.cid = cidRemap.get(arg.cid);
        if (arg?.mode === 'boolRef' && cidRemap.has(arg.cid)) arg.cid = cidRemap.get(arg.cid);
        if (arg?.mode === 'boolCond' && arg.dsl) remapDslCids(arg.dsl, cidRemap);
      }
      (node.children || []).forEach((child) => remapNodeCidRefs(child, cidRemap));
      (node.elseChildren || []).forEach((child) => remapNodeCidRefs(child, cidRemap));
    }

    function remapDslCids(cond: Record<string, any>, cidRemap: Map<string, string>): void {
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
        for (const item of cond.items) remapDslCids(item, cidRemap);
      } else if (cond.op === 'not') {
        remapDslCids(cond.item, cidRemap);
      } else if (cond.op === 'if') {
        remapDslCids(cond.then, cidRemap);
        if (cond.else) remapDslCids(cond.else, cidRemap);
      }
      for (const ref of Object.values(cond.refs || {})) {
        const r = ref as Record<string, any>;
        if (!r || typeof r !== 'object') continue;
        if (typeof r.ref_bool === 'string' && cidRemap.has(r.ref_bool)) {
          r.ref_bool = cidRemap.get(r.ref_bool);
        }
        if (typeof r.ref === 'string' && cidRemap.has(r.ref)) r.ref = cidRemap.get(r.ref);
        if (r.condition) remapDslCids(r.condition, cidRemap);
      }
    }

    function collectUsedParamCounts(): Map<string, number> {
      const counts = new Map<string, number>();
      const seen = new Set<string>();
      const state = get();
      scanParamIds(state.cond, seen, counts);
      scanParamIds(state.eff, seen, counts);
      scanParamIds(state.rootValue, seen, counts);
      return counts;
    }

    function inputParamIds(): string[] {
      return get()
        .input.filter((s): s is { type: 'param'; paramId: string } => s.type === 'param')
        .map((s) => s.paramId);
    }

    function nextParamId(): string {
      const used = new Set(get().params.map((p) => p.id));
      let n = 1;
      while (used.has(`p${n}`)) n += 1;
      return `p${n}`;
    }

    function ensureChip(list: Record<string, unknown>[], paramId: string): Record<string, unknown>[] {
      if (list.some((v) => v.mode === 'param' && v.paramId === paramId)) return list;
      return [...list, { mode: 'param', paramId }];
    }

    function createParamIn(
      name: string,
      type: ComboParamType,
      mapping?: ComboParamMappingEntry[],
    ): ComboParamResult {
      const state = get();
      const trimmed = name.trim();
      const candidate: ComboParam = {
        id: nextParamId(),
        name: trimmed,
        type,
        ...(mapping && mapping.length ? { mapping: deepClone(mapping) } : {}),
      };
      const error = validateComboParams([...state.params, candidate]);
      if (error) return { ok: false, error };
      return { ok: true, param: candidate };
    }

    function slotType(ref: ComboSlotRef): ComboParamType | null {
      if (ref.kind === 'pathArg') return pathArgType(ref.key);
      if (ref.kind === 'valueArg') {
        const root = get().rootValue;
        if (!root || (root.mode !== 'state' && root.mode !== 'before')) return null;
        return pathArgType(ref.key);
      }
      const node = findNode(ref.uid);
      if (!node) return null;
      if (ref.kind === 'assertValue') {
        return assertKindToParam(statePathDefOf(node)?.kind);
      }
      const def = defOf(node.kind, node.op);
      const param = def?.params?.find((p) => p.key === ref.key);
      return param ? comboTypeOfParam(param) : null;
    }

    function slotParamId(ref: ComboSlotRef): string | null {
      if (ref.kind === 'valueArg') {
        const args = (get().rootValue?.args as Record<string, unknown> | undefined) ?? {};
        const arg = args[ref.key] as Record<string, unknown> | undefined;
        return arg?.mode === 'param' ? String(arg.paramId) : null;
      }
      const node = findNode(ref.uid);
      if (!node) return null;
      if (ref.kind === 'nodeParam') {
        const r = node.refs?.[ref.key] as Record<string, unknown> | undefined;
        return r?.mode === 'param' ? String(r.paramId) : null;
      }
      if (ref.kind === 'pathArg') {
        const r = node.filterArgs?.[ref.key] as Record<string, unknown> | undefined;
        return r?.mode === 'param' ? String(r.paramId) : null;
      }
      const r = node.specialValues?.value as Record<string, unknown> | undefined;
      return r?.mode === 'param' ? String(r.paramId) : null;
    }

    function slotOldComp(ref: ComboSlotRef): Record<string, unknown> | null {
      if (ref.kind === 'valueArg') {
        const args = (get().rootValue?.args as Record<string, unknown> | undefined) ?? {};
        const arg = args[ref.key] as Record<string, unknown> | undefined;
        return arg && arg.mode !== 'param' && ValueModel.isComponent(arg) ? deepClone(arg) : null;
      }
      const node = findNode(ref.uid);
      if (!node) return null;
      const raw =
        ref.kind === 'nodeParam'
          ? node.refs?.[ref.key]
          : ref.kind === 'pathArg'
            ? node.filterArgs?.[ref.key]
            : node.specialValues?.value;
      const comp = raw as Record<string, unknown> | undefined;
      return comp && comp.mode !== 'param' && ValueModel.isComponent(comp) ? deepClone(comp) : null;
    }

    function setSlotParam(ref: ComboSlotRef, paramId: string): void {
      if (ref.kind === 'valueArg') {
        const root = get().rootValue;
        if (!root) return;
        const args = { ...((root.args as Record<string, unknown>) || {}) };
        args[ref.key] = { mode: 'param', paramId };
        root.args = args;
        return;
      }
      const node = findNode(ref.uid);
      if (!node) return;
      if (ref.kind === 'nodeParam') {
        node.refs = node.refs || {};
        node.refs[ref.key] = { mode: 'param', paramId };
        delete node.params[ref.key];
        return;
      }
      if (ref.kind === 'pathArg') {
        const raw = String(node.params.path || '');
        const parsed = StatePaths.parse(raw);
        if (parsed && parsed.def.params.length) {
          node.params.path = parsed.def.template;
          node.filterArgs = { ...(parsed.args as Record<string, unknown>), ...(node.filterArgs || {}) };
        }
        node.filterArgs = node.filterArgs || {};
        node.filterArgs[ref.key] = { mode: 'param', paramId };
        return;
      }
      node.specialValues = node.specialValues || {};
      node.specialValues.value = { mode: 'param', paramId };
      delete node.params.value;
      delete node.params.value_ref;
    }

    function clearSlot(ref: ComboSlotRef): void {
      if (ref.kind === 'valueArg') {
        const root = get().rootValue;
        if (!root) return;
        const args = { ...((root.args as Record<string, unknown>) || {}) };
        delete args[ref.key];
        root.args = args;
        return;
      }
      const node = findNode(ref.uid);
      if (!node) return;
      if (ref.kind === 'nodeParam') {
        if (node.refs) delete node.refs[ref.key];
        return;
      }
      if (ref.kind === 'pathArg') {
        if (node.filterArgs) delete node.filterArgs[ref.key];
        return;
      }
      if (node.specialValues) delete node.specialValues.value;
      node.params.value_mode = 'literal';
    }

    function collectExposableSlots(): ExposableSlot[] {
      const state = get();
      const out: ExposableSlot[] = [];
      const ctx = mapCtx();

      const push = (
        node: TriggerDraftNode,
        ref: ComboSlotRef,
        label: string,
        type: ComboParamType,
        current: string,
        exposedParamId: string | null,
      ): void => {
        const def = defOf(node.kind, node.op);
        out.push({
          ref,
          slotKey: slotKey(ref),
          uid: node.uid,
          cid: node.cid || '?',
          opLabel: def?.label || node.op,
          label,
          type,
          current,
          exposedParamId,
        });
      };

      const scanNode = (node: TriggerDraftNode): void => {
        const def = defOf(node.kind, node.op);
        if (!def) return;
        if (def.branches) {
          for (const child of node.children || []) scanNode(child);
          for (const child of node.elseChildren || []) scanNode(child);
        }
        if (def.group) {
          for (const child of node.children || []) scanNode(child);
          return;
        }
        for (const param of def.params || []) {
          if (param.patch && node.patchKey && param.key !== node.patchKey) continue;
          const type = comboTypeOfParam(param);
          if (!type) continue;
          const ref = node.refs?.[param.key] as Record<string, unknown> | undefined;
          const exposed = ref?.mode === 'param' ? String(ref.paramId) : null;
          const current = exposed
            ? '已暴露'
            : ref
              ? '值组件'
              : String(node.params?.[param.key] ?? '') || '—';
          push(
            node,
            { kind: 'nodeParam', uid: node.uid, key: param.key },
            param.label,
            type,
            current,
            exposed,
          );
        }

        if (node.op !== 'state_assert') return;
        const pdef = statePathDefOf(node);
        if (!pdef) return;
        const parsed = StatePaths.parse(String(node.params.path || ''));
        for (const key of pdef.params) {
          const type = pathArgType(key);
          if (!type) continue;
          const flow = node.filterArgs?.[key] as Record<string, unknown> | undefined;
          const exposed = flow?.mode === 'param' ? String(flow.paramId) : null;
          const current = exposed
            ? '已暴露'
            : flow
              ? '值组件'
              : String(parsed?.args?.[key] ?? defaultPathArg(key, ctx as never)) || '—';
          push(
            node,
            { kind: 'pathArg', uid: node.uid, key },
            `参数 ${key}`,
            type,
            current,
            exposed,
          );
        }
        if (String(node.params.cmp) !== 'changed') {
          const type = assertKindToParam(pdef.kind);
          if (type) {
            const special = node.specialValues?.value as Record<string, unknown> | undefined;
            const exposed = special?.mode === 'param' ? String(special.paramId) : null;
            const current = exposed
              ? '已暴露'
              : special
                ? '值组件'
                : String(node.params.value ?? '') || '—';
            push(
              node,
              { kind: 'assertValue', uid: node.uid },
              '预期值',
              type,
              current,
              exposed,
            );
          }
        }
      };

      if (state.comboKind === 'condition') {
        for (const node of state.cond) scanNode(node);
      } else if (state.comboKind === 'effect') {
        for (const node of state.eff) scanNode(node);
      } else {
        const root = state.rootValue;
        if (root && (root.mode === 'state' || root.mode === 'before')) {
          const rawPath = String(root.path || '');
          const pdef =
            StatePaths.DEFS.find((d) => d.template === rawPath) ||
            StatePaths.parse(rawPath)?.def ||
            null;
          const parsed = StatePaths.parse(rawPath);
          const rootArgs = (root.args as Record<string, unknown> | undefined) ?? {};
          for (const key of pdef?.params || []) {
            const type = pathArgType(key);
            if (!type) continue;
            const arg = rootArgs[key] as Record<string, unknown> | undefined;
            const exposed = arg?.mode === 'param' ? String(arg.paramId) : null;
            const current = exposed
              ? '已暴露'
              : arg
                ? '值组件'
                : String(parsed?.args?.[key] ?? '') || '—';
            out.push({
              ref: { kind: 'valueArg', key },
              slotKey: slotKey({ kind: 'valueArg', key }),
              uid: 0,
              cid: '组合值',
              opLabel: '组合值',
              label: `参数 ${key}`,
              type,
              current,
              exposedParamId: exposed,
            });
          }
        }
      }
      return out;
    }

    function validateFragment(): string | null {
      const state = get();
      const ctx = relaxedBuildCtx();
      try {
        if (state.comboKind === 'condition') {
          if (!state.cond.length) return '请至少添加一个条件组件';
          for (const node of state.cond) build.buildCondition(node, ctx as never);
        } else if (state.comboKind === 'effect') {
          if (!state.eff.length) return '请至少添加一个效果组件';
          for (const node of state.eff) build.buildEffect(node, ctx as never);
        } else {
          const root = state.rootValue;
          if (!root) return '请先创建组合值';
          if (root.mode === 'param') {
            if (!state.params.some((p) => p.id === root.paramId)) return '组合值引用了不存在的参数';
          } else if (root.mode === 'state' || root.mode === 'before') {
            const def =
              StatePaths.DEFS.find((d) => d.template === root.path) ||
              StatePaths.parse(String(root.path || ''))?.def;
            if (!def) return '组合值的 gamestate 路径非法';
            const rootArgs = (root.args as Record<string, unknown> | undefined) ?? {};
            for (const key of def.params) {
              const arg = rootArgs[key];
              if (arg === undefined || arg === null || arg === '') {
                if (ValueModel.isComponent(arg)) continue;
                return `请填写组合值参数「${key}」`;
              }
            }
          } else if (root.mode === 'variable') {
            if (!String(root.varId || '').trim()) return '请选择组合值变量';
          } else if (!ValueModel.isComponent(root)) {
            return '组合值必须是值组件';
          }
        }
        return null;
      } catch (err) {
        const e = err as Error & { cid?: string };
        set({ errorCid: e.cid ?? null });
        return e instanceof Error ? e.message : String(err);
      }
    }

    return {
      version: 0,
      comboKind: 'condition',
      meta: { name: '', componentName: '', description: '' },
      params: [],
      input: [],
      rootValue: null,
      dirty: false,
      savedAsset: null,
      selectedParamId: null,
      inputRevision: 0,
      editing: null,
      cond: [],
      eff: [],
      free: [],
      freeValues: [],
      inline: [],
      boolEditor: null,
      hint: '',
      hintError: false,
      errorCid: null,
      pick: null,
      dialog: null,
      ctxMenu: null,
      folders: [],
      folderTriggers: {},

      bump,
      setHint: (text, isError = false) => set({ hint: text, hintError: isError }),

      openBoolEditor: (owner: any, comp: Record<string, unknown>) => {
        if (get().boolEditor) {
          get().setHint('请先关闭当前布尔值编辑器', true);
          return;
        }
        if (comp.mode === 'boolRef') {
          set({ boolEditor: { owner, comp: deepClone(comp) }, version: get().version + 1 });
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
          inline: [...(get().inline || []), root],
          boolEditor: { owner, comp: deepClone(comp), rootUid: root.uid },
          version: get().version + 1,
        });
      },
      closeBoolEditor: () => {
        const ed = get().boolEditor;
        if (!ed) return;
        set({
          inline:
            ed.rootUid !== undefined
              ? (get().inline || []).filter((node: TriggerDraftNode) => node.uid !== ed.rootUid)
              : get().inline || [],
          boolEditor: null,
          version: get().version + 1,
        });
      },
      commitBoolEditor: (comp: Record<string, unknown>) => {
        const ed = get().boolEditor;
        if (!ed) return;
        const next = deepClone(comp);
        if (ed.owner.kind === 'node') {
          get().setNodeRef(ed.owner.uid, ed.owner.key, next);
        } else if (ed.owner.kind === 'free') {
          get().updateFreeValue(ed.owner.index, next);
        } else if (ed.owner.kind === 'root') {
          get().setRootValue(next);
        }
        set({
          inline:
            ed.rootUid !== undefined
              ? (get().inline || []).filter((node: TriggerDraftNode) => node.uid !== ed.rootUid)
              : get().inline || [],
          boolEditor: null,
          version: get().version + 1,
        });
      },
      buildInlineCondition: (root: TriggerDraftNode) => {
        let dsl = build.buildCondition(root, relaxedBuildCtx() as never) as Record<string, unknown>;
        if (dsl && dsl.op === 'and' && Array.isArray(dsl.items) && dsl.items.length === 1) {
          dsl = dsl.items[0] as Record<string, unknown>;
        }
        return dsl;
      },

      resetForNew: (kind, name) => {
        uidSeq = 1;
        cidSeq = 1;
        usedCids.clear();
        set({
          comboKind: kind,
          meta: { name: name ?? '', componentName: '', description: '' },
          params: [],
          input: [],
          rootValue: null,
          cond: [],
          eff: [],
          free: [],
          freeValues: [],
          inline: [],
          boolEditor: null,
          version: get().version + 1,
          inputRevision: get().inputRevision + 1,
          dirty: false,
          hint: '',
          hintError: false,
          errorCid: null,
          selectedParamId: null,
          savedAsset: null,
        });
      },

      setComboKind: (kind, name) => get().resetForNew(kind, name),

      loadFromLogic: (logic, assetName) => {
        resetCidsForFragment(logic.fragment);
        const params = deepClone(logic.params || []);
        const freeValues = params.map((p) => ({ mode: 'param', paramId: p.id }));
        set({
          comboKind: logic.combo_kind,
          meta: {
            name: assetName ?? '',
            componentName: logic.component_name,
            description: logic.description,
          },
          params,
          input: deepClone(logic.input || []),
          cond: logic.combo_kind === 'condition' ? deepClone(logic.fragment.nodes || []) : [],
          eff: logic.combo_kind === 'effect' ? deepClone(logic.fragment.nodes || []) : [],
          rootValue:
            logic.combo_kind === 'value'
              ? deepClone((logic.fragment.value ?? null) as Record<string, unknown> | null)
              : null,
          free: [],
          freeValues,
          inline: [],
          boolEditor: null,
          version: get().version + 1,
          inputRevision: get().inputRevision + 1,
          dirty: false,
          hint: '',
          hintError: false,
          errorCid: null,
          selectedParamId: null,
        });
      },

      setMeta: (patch) => {
        set({ meta: { ...get().meta, ...patch }, version: get().version + 1, dirty: true });
      },

      selectParam: (id) => set({ selectedParamId: id }),

      setInput: (input) => {
        set({ input: deepClone(input), version: get().version + 1, dirty: true });
      },

      setRootValue: (comp) => {
        set({ rootValue: comp ? deepClone(comp) : null, version: get().version + 1, dirty: true });
      },

      addParam: (name, type, mapping) => {
        const result = createParamIn(name, type, mapping);
        if (!result.ok || !result.param) return result;
        const state = get();
        set({
          params: [...state.params, result.param],
          freeValues: ensureChip([...state.freeValues], result.param.id),
          version: state.version + 1,
          dirty: true,
          hint: `已创建参数「${result.param.name}」`,
          hintError: false,
        });
        return result;
      },

      updateParamDef: (id, patch) => {
        const state = get();
        const param = state.params.find((p) => p.id === id);
        if (!param) return { ok: false, error: '参数不存在' };
        if (patch.type && patch.type !== param.type) {
          const counts = collectUsedParamCounts();
          if ((counts.get(id) ?? 0) > 0) {
            return { ok: false, error: `参数「${param.name}」正在使用，不能修改类型` };
          }
        }
        const next: ComboParam = {
          ...param,
          ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
          ...(patch.type !== undefined ? { type: patch.type } : {}),
        };
        if (next.type !== 'int' && next.type !== 'bool') delete next.mapping;
        const nextParams = state.params.map((p) => (p.id === id ? next : p));
        const error = validateComboParams(nextParams);
        if (error) return { ok: false, error };
        set({ params: nextParams, version: state.version + 1, dirty: true });
        return { ok: true, param: next };
      },

      setParamMapping: (id, mapping) => {
        const state = get();
        const param = state.params.find((p) => p.id === id);
        if (!param) return { ok: false, error: '参数不存在' };
        if (param.type !== 'int' && param.type !== 'bool') {
          return { ok: false, error: '只有 int/bool 参数可以配置文本映射' };
        }
        const next: ComboParam = {
          ...param,
          mapping: mapping && mapping.length ? deepClone(mapping) : undefined,
        };
        if (!next.mapping) delete next.mapping;
        const nextParams = state.params.map((p) => (p.id === id ? next : p));
        const error = validateComboParams(nextParams);
        if (error) return { ok: false, error };
        set({ params: nextParams, version: state.version + 1, dirty: true });
        return { ok: true, param: next };
      },

      removeParam: (id) => {
        const state = get();
        const param = state.params.find((p) => p.id === id);
        if (!param) return { ok: false, error: '参数不存在' };
        const counts = collectUsedParamCounts();
        if ((counts.get(id) ?? 0) > 0) {
          return { ok: false, error: `参数「${param.name}」还在第一区使用，请先移除对应参数槽` };
        }
        if (state.input.some((s) => s.type === 'param' && s.paramId === id)) {
          return { ok: false, error: `参数「${param.name}」还在第二区出现，请先移除` };
        }
        set({
          params: state.params.filter((p) => p.id !== id),
          freeValues: state.freeValues.filter((v) => !(v.mode === 'param' && v.paramId === id)),
          version: state.version + 1,
          dirty: true,
          hint: `已删除参数「${param.name}」`,
          hintError: false,
        });
        return { ok: true };
      },

      exposeSlot: (ref, name) => {
        const state = get();
        const type = slotType(ref);
        if (!type) return { ok: false, error: '该参数槽不支持暴露' };
        if (slotParamId(ref)) return { ok: false, error: '该参数槽已经暴露' };
        const result = createParamIn(name, type);
        if (!result.ok || !result.param) return result;
        const old = slotOldComp(ref);
        setSlotParam(ref, result.param.id);
        const nextFree = ensureChip([...state.freeValues], result.param.id);
        set({
          params: [...state.params, result.param],
          freeValues: old ? [...nextFree, old] : nextFree,
          version: state.version + 1,
          dirty: true,
          hint: `已暴露参数「${result.param.name}」`,
          hintError: false,
          errorCid: null,
        });
        return result;
      },

      unexposeSlot: (ref) => {
        const state = get();
        const paramId = slotParamId(ref);
        if (!paramId) return { ok: false, error: '该参数槽没有暴露' };
        const param = state.params.find((p) => p.id === paramId);
        if (!param) return { ok: false, error: '参数不存在' };
        const counts = collectUsedParamCounts();
        if ((counts.get(paramId) ?? 0) > 1) {
          return { ok: false, error: `参数「${param.name}」还在其它槽使用，请先取消其它暴露` };
        }
        if (state.input.some((s) => s.type === 'param' && s.paramId === paramId)) {
          return { ok: false, error: `参数「${param.name}」已放入第二区，请先移除第二区引用` };
        }
        clearSlot(ref);
        set({
          params: state.params.filter((p) => p.id !== paramId),
          freeValues: state.freeValues.filter(
            (v) => !(v.mode === 'param' && v.paramId === paramId),
          ),
          version: state.version + 1,
          dirty: true,
          hint: `已取消暴露「${param.name}」`,
          hintError: false,
        });
        return { ok: true };
      },

      collectExposableSlots,
      getUsedParamCounts: collectUsedParamCounts,
      getInputParamIds: inputParamIds,

      addNode: (kind, op, target, groupUid) => {
        const def = defOf(kind, op);
        if (!def) return;
        const node = model.newNode(op, kind);
        if (target === 'group' || target === 'ifThen' || target === 'ifElse') {
          const parent = groupUid !== undefined ? findNode(groupUid) : null;
          if (!parent) return;
          if (parent.op !== 'if' && target !== 'group') return;
          if (parent.kind && parent.kind !== kind) {
            get().setHint('分支类型不匹配', true);
            return;
          }
          if (model.isAncestor(node.uid, parent as never)) {
            get().setHint('不能放入自身或子级', true);
            return;
          }
          if (target === 'ifElse') {
            parent.elseChildren = parent.elseChildren || [];
            parent.elseChildren.push(node);
          } else {
            parent.children.push(node);
          }
        } else if (target === 'cond') {
          get().cond.push(node);
        } else if (target === 'eff') {
          get().eff.push(node);
        } else {
          get().free.push(node);
        }
        touch();
        set({ hint: '', hintError: false });
      },

      removeNode: (uid) => {
        const found = model.findEntry(uid) as {
          node: TriggerDraftNode;
          list: TriggerDraftNode[];
          index: number;
        } | null;
        if (!found) return;
        found.list.splice(found.index, 1);
        for (const child of found.node.children || []) get().free.push(child);
        for (const child of found.node.elseChildren || []) get().free.push(child);
        touch();
      },

      copyNode: (uid) => {
        const found = model.findEntry(uid) as {
          node: TriggerDraftNode;
          list: TriggerDraftNode[];
          index: number;
        } | null;
        if (!found) return;
        const cidRemap = new Map<string, string>();
        const copy = cloneNodeDeep(found.node, cidRemap);
        remapNodeCidRefs(copy, cidRemap);
        found.list.splice(found.index + 1, 0, copy);
        touch();
        set({ hint: '已复制组件', hintError: false });
      },

      moveNode: (uid, target, index, groupUid) => {
        const found = model.findEntry(uid) as {
          node: TriggerDraftNode;
          list: TriggerDraftNode[];
          index: number;
        } | null;
        if (!found) return;
        let group: TriggerDraftNode | null = null;
        if (
          (target === 'group' || target === 'ifThen' || target === 'ifElse') &&
          groupUid !== undefined
        ) {
          group = findNode(groupUid);
        }
        if (target === 'group' && (!group || model.isAncestor(uid, group as never))) {
          get().setHint('不能放入自身或子级', true);
          return;
        }
        if (target === 'ifThen' || target === 'ifElse') {
          if (!group || group.op !== 'if' || model.isAncestor(group.uid, found.node as never)) {
            get().setHint('不能放入自身或子级', true);
            return;
          }
        }
        if (
          (target === 'ifThen' || target === 'ifElse') &&
          group &&
          group.kind &&
          group.kind !== found.node.kind
        ) {
          get().setHint('分支类型不匹配', true);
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
                  ? get().cond
                  : target === 'eff'
                    ? get().eff
                    : get().free;
        const sameList = found.list === targetList;
        const insertIndex = sameList && found.index < index ? index - 1 : index;
        found.list.splice(found.index, 1);
        targetList.splice(Math.max(0, Math.min(insertIndex, targetList.length)), 0, found.node);
        touch();
        set({ hint: '', hintError: false });
      },

      updateNode: (uid, fn) => {
        const node = findNode(uid);
        if (!node) return;
        fn(node);
        touch();
      },

      updateParam: (uid, key, value) => {
        const node = findNode(uid);
        if (!node) return;
        node.params[key] = value;
        const def = defOf(node.kind, node.op);
        const param = def?.params?.find((p) => p.key === key);
        if (param?.patch) node.patchKey = key;
        touch();
      },

      setPatchKey: (uid, key) => {
        const node = findNode(uid);
        if (!node) return;
        const def = defOf(node.kind, node.op);
        const patchParams = patchParamsOf(def);
        if (!patchParams.some((p) => p.key === key)) return;
        const parked: Record<string, unknown>[] = [];
        for (const p of patchParams) {
          if (p.key === key) continue;
          const comp = node.refs?.[p.key];
          if (comp && ValueModel.isComponent(comp)) parked.push(deepClone(comp));
          if (node.refs) delete node.refs[p.key];
          node.params[p.key] = patchDefaultValue(p);
        }
        node.patchKey = key;
        touch();
        if (parked.length) {
          set({ freeValues: [...get().freeValues, ...parked] });
        }
      },

      setNodeRef: (uid, key, comp) => {
        const node = findNode(uid);
        if (!node) return;
        node.refs = node.refs || {};
        if (comp) {
          node.refs[key] = comp;
          if (comp.mode === 'param') delete node.params[key];
        } else {
          delete node.refs[key];
        }
        touch();
      },

      setChoiceOptions: (uid, options) => {
        const node = findNode(uid);
        if (!node) return;
        node.choiceOptions = options;
        touch();
      },

      addFreeValue: (comp) => {
        set({
          freeValues: [...get().freeValues, deepClone(comp)],
          version: get().version + 1,
          dirty: true,
        });
      },

      updateFreeValue: (index, comp) => {
        const state = get();
        if (index < 0 || index >= state.freeValues.length) return;
        const next = [...state.freeValues];
        next[index] = deepClone(comp);
        set({ freeValues: next, version: state.version + 1, dirty: true });
      },

      duplicateFreeValue: (index) => {
        const state = get();
        const comp = state.freeValues[index];
        if (!comp) return;
        const next = [...state.freeValues];
        next.splice(index + 1, 0, deepClone(comp));
        set({ freeValues: next, version: state.version + 1, dirty: true });
      },

      removeFreeValue: (index) => {
        const state = get();
        const comp = state.freeValues[index] as Record<string, unknown> | undefined;
        if (!comp) return;
        const next = [...state.freeValues];
        next.splice(index, 1);
        // 参数值组件自动补充：拖入参数槽或点删除后，游离区始终保留一份
        if (comp.mode === 'param' && typeof comp.paramId === 'string') {
          const paramId = comp.paramId;
          const stillExists = state.params.some((p) => p.id === paramId);
          const hasChip = next.some((v) => v.mode === 'param' && v.paramId === paramId);
          if (stillExists && !hasChip) next.push({ mode: 'param', paramId });
        }
        set({ freeValues: next, version: state.version + 1, dirty: true });
      },

      openTextDialog: (uid, key) => set({ dialog: { type: 'text', uid, key } }),
      openOrderDialog: (uid, key) => set({ dialog: { type: 'order', uid, key } }),
      closeDialog: () => set({ dialog: null }),
      setCtxMenu: (ctxMenu) => set({ ctxMenu }),

      armPick: () => {
        set({
          pick: null,
          hint: '组合编辑器没有地图拾取，请直接填写',
          hintError: false,
          version: get().version + 1,
        });
      },
      cancelPick: () => {
        set({ pick: null, hint: '', hintError: false, version: get().version + 1 });
      },

      pickText: (id) => {
        const dialog = get().dialog as {
          type: string;
          onPick?: (value: string) => void;
        } | null;
        if (dialog?.type === 'pickText' && dialog.onPick) {
          dialog.onPick(id);
          set({ dialog: null, version: get().version + 1 });
        }
      },

      submit: () => {
        const error = get().validateForSave();
        if (error) {
          get().setHint(error, true);
          return false;
        }
        get().setHint('组合草稿校验通过');
        return true;
      },

      cancelEdit: () => undefined,
      setEditingMeta: () => undefined,

      toLogic: () => {
        const state = get();
        const fragment =
          state.comboKind === 'value'
            ? { kind: 'value' as const, value: deepClone(state.rootValue ?? undefined) }
            : {
                kind: state.comboKind,
                nodes: deepClone(state.comboKind === 'condition' ? state.cond : state.eff),
              };
        const logic: TriggerComboLogic = {
          schema_version: TRIGGER_COMBO_SCHEMA_VERSION,
          combo_kind: state.comboKind,
          component_name: state.meta.componentName.trim(),
          description: state.meta.description,
          params: deepClone(state.params),
          fragment,
          input: deepClone(state.input),
        };
        return normalizeTriggerComboLogic(logic) ?? logic;
      },

      validateForSave: () => {
        const state = get();
        const nameError = validateComboName(state.meta.name);
        if (nameError) return nameError;
        const componentError = validateComboComponentName(state.meta.componentName);
        if (componentError) return componentError;
        const descriptionError = validateComboDescription(state.meta.description);
        if (descriptionError) return descriptionError;
        const paramsError = validateComboParams(state.params);
        if (paramsError) return paramsError;
        return validateComboInput(state.input, state.params);
      },

      validateForPublish: () => {
        const saveError = get().validateForSave();
        if (saveError) return saveError;
        const fragmentError = validateFragment();
        if (fragmentError) return fragmentError;
        const state = get();
        const counts = collectUsedParamCounts();
        for (const param of state.params) {
          if (!counts.get(param.id)) return `参数「${param.name}」尚未在第一区使用`;
        }
        const inputIds = new Set(inputParamIds());
        for (const id of counts.keys()) {
          const param = state.params.find((p) => p.id === id);
          if (param && !inputIds.has(id)) return `参数「${param.name}」还没有放入第二区`;
        }
        for (const id of inputIds) {
          if (!counts.get(id)) {
            const param = state.params.find((p) => p.id === id);
            return `参数「${param?.name ?? id}」已不在第一区使用，请从第二区移除`;
          }
        }
        if (counts.size > 0 && state.input.length === 0) return '第二区输入界面不能为空';
        const publishError = triggerComboPublishError(get().toLogic());
        if (publishError) return publishError;
        set({ errorCid: null });
        return null;
      },

      markClean: () => set({ dirty: false }),
      setSavedAsset: (asset) => set({ savedAsset: asset }),
    };
  });

  return { store, runtime: runtime! };
}
