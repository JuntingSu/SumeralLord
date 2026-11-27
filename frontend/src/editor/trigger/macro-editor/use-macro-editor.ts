// 宏编辑器状态：复用 editorReducer / MacroDef 序列化 / 共享校验，再叠加展示与符号派生。
import { useMemo, useReducer, useState, type Dispatch } from 'react';
import type { MacroDef, SlotDef, TypeId } from '@dl/shared';
import { fromMacroDef } from '../editor/model/from-shared';
import { createDocAllocator } from '../editor/model/nodes';
import { createMacroProfile } from '../editor/model/profile';
import { buildMacroDef } from '../editor/model/to-shared';
import {
  createAllocator,
  type EditorDoc,
  type EditorIssue,
  type MacroMeta,
} from '../editor/model/types';
import { createEditorState, editorReducer, type EditorAction, type EditorState } from '../editor/state/editor-reducer';
import { createMacroPickerHost } from '../editor/pickers/macro-picker-host';
import { renameParam } from './model/display';
import {
  deriveHoles,
  deriveSlots,
  deriveValues,
  nextHoleName,
  type HoleInfo,
  type SlotInfo,
  type ValueInfo,
} from './model/holes';
import { localIssues, mergeIssues } from './model/validation';

export interface MacroEditorApi {
  state: EditorState;
  dispatch: Dispatch<EditorAction>;
  meta: MacroMeta;
  setMeta: (updater: (meta: MacroMeta) => MacroMeta) => void;
  profile: ReturnType<typeof createMacroProfile>;
  issues: EditorIssue[];
  sharedIssues: EditorIssue[];
  holes: HoleInfo[];
  slots: SlotInfo[];
  values: ValueInfo[];
  macro: MacroDef | null;
  buildError: string;
  slotRefs: string[];
  holeOptions: string[];
  newHole: () => string;
  renameHole: (from: string, to: string) => void;
  newSlot: (slotKind: 'condition' | 'effect') => string;
  updateSlot: (name: string, patch: Partial<SlotDef>) => void;
  removeSlot: (name: string) => void;
  setHoleTypeDefault: (name: string, type: TypeId | undefined) => void;
  build: (version?: number) => MacroDef;
}

export interface MacroEditorInit {
  doc: EditorDoc;
  meta: MacroMeta;
}

export function macroInitFromDef(macro: MacroDef): MacroEditorInit {
  const parsed = fromMacroDef(macro, createAllocator());
  return { doc: parsed.doc, meta: parsed.meta };
}

export function useMacroEditor(init: MacroEditorInit): MacroEditorApi {
  const [state, dispatch] = useReducer(editorReducer, undefined, () =>
    // 续接已有 uid：否则新建的组件会领到与既有节点相同的 uid
    createEditorState(init.doc, createDocAllocator(init.doc)),
  );
  const [meta, setMetaState] = useState<MacroMeta>(init.meta);
  const pickers = useMemo(() => createMacroPickerHost(), []);
  const profile = useMemo(() => createMacroProfile(meta, pickers), [meta, pickers]);

  const holes = useMemo(() => deriveHoles(state.doc, meta), [state.doc, meta]);
  const slots = useMemo(() => deriveSlots(state.doc, meta), [state.doc, meta]);
  const values = useMemo(() => deriveValues(state.doc, meta), [state.doc, meta]);

  const sharedIssues = useMemo(() => profile.validate(state.doc, meta), [profile, state.doc, meta]);
  const issues = useMemo(
    () => mergeIssues(sharedIssues, localIssues(state.doc, meta, holes, slots, values)),
    [sharedIssues, state.doc, meta, holes, slots, values],
  );

  // 一次 build 同时产出结果与错误信息：序列化较重，避免每次 doc 变化跑两遍
  const built = useMemo(() => {
    try {
      return { macro: buildMacroDef(state.doc, meta), buildError: '' };
    } catch (error) {
      return { macro: null, buildError: error instanceof Error ? error.message : String(error) };
    }
  }, [state.doc, meta]);
  const macro = built.macro;
  const buildError = built.buildError;

  const setMeta = (updater: (current: MacroMeta) => MacroMeta): void => {
    setMetaState((current) => updater(current));
  };

  const newHole = (): string => {
    const name = nextHoleName(holes);
    setMeta((current) => ({
      ...current,
      orphanHoles: [...(current.orphanHoles ?? []), name],
    }));
    return name;
  };

  const renameHole = (from: string, to: string): void => {
    const next = to.trim();
    if (!next || next === from) return;
    // 允许改到已有注释：两次出现合并成同一个洞，类型交集交给共享校验判断。
    dispatch({ type: 'renameHole', from, to: next });
    setMeta((current) => {
      const orphanHoles = (current.orphanHoles ?? [])
        .filter((name) => name !== from)
        .map((name) => (name === from ? next : name));
      const holeDefaults = { ...(current.holeDefaults ?? {}) };
      if (Object.prototype.hasOwnProperty.call(holeDefaults, from)) {
        if (!Object.prototype.hasOwnProperty.call(holeDefaults, next)) {
          holeDefaults[next] = holeDefaults[from];
        }
        delete holeDefaults[from];
      }
      return {
        ...current,
        orphanHoles,
        holeDefaults,
        display: {
          ...current.display,
          template: renameParam(current.display.template, from, next),
        },
      };
    });
  };

  const newSlot = (slotKind: 'condition' | 'effect'): string => {
    const used = new Set(meta.slots.map((slot) => slot.name));
    let index = meta.slots.length + 1;
    while (used.has(`slot${index}`)) index += 1;
    const name = `slot${index}`;
    setMeta((current) => ({
      ...current,
      slots: [
        ...current.slots,
        {
          name,
          label: `插槽${index}`,
          slotKind,
          cardinality: 'single',
          optional: true,
        },
      ],
    }));
    return name;
  };

  const updateSlot = (name: string, patch: Partial<SlotDef>): void => {
    setMeta((current) => ({
      ...current,
      slots: current.slots.map((slot) => (slot.name === name ? { ...slot, ...patch } : slot)),
    }));
  };

  const removeSlot = (name: string): void => {
    setMeta((current) => ({
      ...current,
      slots: current.slots.filter((slot) => slot.name !== name),
    }));
  };

  const setHoleTypeDefault = (name: string, type: TypeId | undefined): void => {
    setMeta((current) => {
      const holeDefaults = { ...(current.holeDefaults ?? {}) };
      if (type) holeDefaults[name] = type;
      else delete holeDefaults[name];
      return { ...current, holeDefaults };
    });
  };

  const build = (version?: number): MacroDef => {
    return buildMacroDef(state.doc, version === undefined ? meta : { ...meta, version });
  };

  return {
    state,
    dispatch,
    meta,
    setMeta,
    profile,
    issues,
    sharedIssues,
    holes,
    slots,
    values,
    macro,
    buildError,
    slotRefs: meta.slots.map((slot) => slot.name),
    holeOptions: holes.map((hole) => hole.name),
    newHole,
    renameHole,
    newSlot,
    updateSlot,
    removeSlot,
    setHoleTypeDefault,
    build,
  };
}
