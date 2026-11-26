// 触发器组合宏编辑会话：内部触发器列表 + 每个触发器的 EditorDoc + 组合展示 / 槽 / 依赖。
import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  ComponentMacroDef,
  DisplaySegment,
  MacroBodyNode,
  SlotDef,
  TriggerDelayV4,
  TriggerMacroBody,
  TriggerMacroDef,
  TriggerMacroEntry,
  TypeId,
} from '@dl/shared';
import { deriveMacroHoles, validateMacroDef, type ValidationIssue } from '@dl/shared';
import { renameParam } from '../model/display';
import {
  collectSlotUsageForRoots,
  deriveHolesForRoots,
  deriveSlotInfos,
  deriveValuesForRoots,
  displaySlotRefs,
  type HoleInfo,
  type SlotInfo,
  type ValueInfo,
} from '../model/holes';
import type { SymbolApi } from '../model/symbol-api';
import { convertMacroNode } from '../../editor/model/to-shared';
import {
  convertMacroNode as convertIncomingMacroNode,
  type ImportContext,
} from '../../editor/model/from-shared';
import {
  collectReferencedCids,
  createDocAllocator,
  docIds,
  isComponentNode,
  isMacroNode,
  walkDoc,
} from '../../editor/model/nodes';
import {
  createSeededAllocator,
  emptyDoc,
  isSlotEntry,
  type EditorDoc,
  type EditorEffectEntry,
  type EditorIssue,
  type EditorNode,
  type UidAllocator,
} from '../../editor/model/types';
import {
  createEditorState,
  editorReducer,
  type EditorAction,
  type EditorState,
} from '../../editor/state/editor-reducer';

export interface TriggerBodyDraft {
  uid: string;
  localId: string;
  priority: number;
  once: boolean;
  repeatable: boolean;
  delay: TriggerDelayV4 | null;
  doc: EditorDoc;
}

export interface TriggerMacroDraft {
  id: string;
  version: number;
  schemaVersion: number;
  label: string;
  slots: SlotDef[];
  holeDefaults: Record<string, TypeId>;
  when: DisplaySegment[];
  then: DisplaySegment[];
  triggers: TriggerBodyDraft[];
  activeUid: string;
  /** 编辑期草稿：已创建但尚未进入宏体的参数洞 */
  orphanHoles: string[];
}

export interface TriggerMacroInit {
  draft: TriggerMacroDraft;
  dependencies: ComponentMacroDef[];
}

function bodyUid(ids: UidAllocator): string {
  return `tb_${ids.nextUid()}`;
}

export function emptyBody(ids: UidAllocator, localId: string): TriggerBodyDraft {
  return {
    uid: bodyUid(ids),
    localId,
    priority: 0,
    once: true,
    repeatable: false,
    delay: null,
    doc: emptyDoc(),
  };
}

function isSlotRefEntry(value: TriggerMacroBody['when']): value is { kind: 'slotRef'; name: string } {
  return !Array.isArray(value) && 'kind' in value && value.kind === 'slotRef';
}

function fromBody(body: TriggerMacroBody, ids: UidAllocator, macros: ComponentMacroDef[]): TriggerBodyDraft {
  const ctx: ImportContext = { ids, values: [], macros: [] };
  const conditionSlot = isSlotRefEntry(body.when) ? body.when.name : null;
  const condition = conditionSlot ? null : convertIncomingMacroNode(body.when as MacroBodyNode, 'condition', ctx);
  // 插槽占位在编辑器里也有位置：整段条件 → conditionSlot，单条效果 → slotEntry
  const effects: EditorEffectEntry[] = body.effects.map((entry) =>
    isSlotRefEntry(entry)
      ? { kind: 'slotEntry', uid: ids.nextUid(), name: entry.name }
      : convertIncomingMacroNode(entry as MacroBodyNode, 'effect', ctx),
  );
  const doc: EditorDoc = {
    condition,
    ...(conditionSlot ? { conditionSlot } : {}),
    effects,
    free: [],
    values: [],
    macros: [...macros],
    selection: { valueUid: null, valueTrail: [] },
  };
  for (const entry of body.components ?? []) {
    const node = convertIncomingMacroNode(entry.node, 'value', ctx);
    if (!isMacroNode(node)) node.cid = entry.cid;
    doc.values.push(node);
  }
  return {
    uid: bodyUid(ids),
    localId: body.id,
    priority: body.priority ?? 0,
    once: body.once !== false,
    repeatable: body.repeatable === true,
    delay: body.delay ? { ...body.delay } : null,
    doc,
  };
}

export function triggerMacroDraftOf(macro: TriggerMacroDef, ids: UidAllocator): TriggerMacroInit {
  const triggers = macro.triggers.map((body) => fromBody(body, ids, macro.dependencies ?? []));
  if (triggers.length === 0) triggers.push(emptyBody(ids, 'T1'));
  return {
    draft: {
      id: macro.id,
      version: macro.version,
      schemaVersion: macro.schemaVersion,
      label: macro.display.label,
      slots: macro.slots.map((slot) => ({ ...slot })),
      holeDefaults: { ...(macro.holeDefaults ?? {}) },
      when: macro.display.when.map((segment) => ({ ...segment })),
      then: macro.display.then.map((segment) => ({ ...segment })),
      triggers,
      activeUid: triggers[0].uid,
      orphanHoles: [],
    },
    dependencies: (macro.dependencies ?? []).map((dep) => ({ ...dep })),
  };
}

/** 空白的触发器组合草稿。 */
export function emptyTriggerMacroDraft(ids: UidAllocator, name: string): TriggerMacroInit {
  const body = emptyBody(ids, 'T1');
  return {
    draft: {
      id: `trigger_macro_${Date.now().toString(36)}`,
      version: 1,
      schemaVersion: 1,
      label: name,
      slots: [],
      holeDefaults: {},
      when: [{ kind: 'text', text: '当 ' }],
      then: [{ kind: 'text', text: '则 ' }],
      triggers: [body],
      activeUid: body.uid,
      orphanHoles: [],
    },
    dependencies: [],
  };
}

// ---------- 序列化 ----------

function collectDependencies(
  triggers: readonly TriggerBodyDraft[],
  deps: ComponentMacroDef[],
): ComponentMacroDef[] {
  const out = new Map<string, ComponentMacroDef>();
  for (const dep of deps) out.set(`${dep.id}@${dep.version}`, dep);
  for (const body of triggers) {
    for (const macro of body.doc.macros) {
      if (macro.kind === 'trigger') continue;
      const key = `${macro.id}@${macro.version}`;
      if (!out.has(key)) out.set(key, macro as ComponentMacroDef);
    }
    walkDoc(body.doc, (node) => {
      if (!isMacroNode(node)) return;
      const found = body.doc.macros.find(
        (macro) => macro.id === node.macroId && macro.version === node.version,
      );
      if (found && found.kind !== 'trigger') {
        const key = `${found.id}@${found.version}`;
        if (!out.has(key)) out.set(key, found as ComponentMacroDef);
      }
    });
  }
  return [...out.values()].filter((dep) =>
    triggers.some((body) =>
      body.doc.macros.some((macro) => macro.id === dep.id && macro.version === dep.version),
    ),
  );
}

function requireCondition(draft: TriggerBodyDraft, doc: EditorDoc): EditorNode {
  if (!doc.condition) throw new Error(`内部触发器 ${draft.localId} 缺少条件根`);
  return doc.condition;
}

function buildBody(draft: TriggerBodyDraft, doc: EditorDoc): TriggerMacroBody {
  const opts = {
    componentCids: collectReferencedCids(doc),
    allowHole: true,
    allowSlotRef: true,
    stack: new Set<string>(),
  };
  const when: TriggerMacroEntry = doc.conditionSlot
    ? { kind: 'slotRef', name: doc.conditionSlot }
    : convertMacroNode(doc, requireCondition(draft, doc), opts);
  const effects: TriggerMacroEntry[] = doc.effects.map((entry) =>
    isSlotEntry(entry) ? { kind: 'slotRef', name: entry.name } : convertMacroNode(doc, entry, opts),
  );
  const body: TriggerMacroBody = {
    id: draft.localId.trim(),
    when,
    effects,
  };
  if (draft.priority) body.priority = draft.priority;
  if (!draft.once) body.once = false;
  if (draft.repeatable) body.repeatable = true;
  if (draft.delay) body.delay = { ...draft.delay };

  const components: Array<{ cid: string; node: MacroBodyNode }> = [];
  for (const cid of opts.componentCids) {
    const master = doc.values.find((node) => isComponentNode(node) && node.cid === cid);
    if (!master) continue;
    components.push({
      cid,
      node: convertMacroNode(doc, master, {
        componentCids: opts.componentCids,
        allowHole: true,
        allowSlotRef: true,
        stack: new Set<string>(),
      }),
    });
  }
  if (components.length > 0) body.components = components;
  return body;
}

/** 组装 TriggerMacroDef；activeDoc 用于把当前编辑中的 doc 覆盖回活动内部触发器。 */
export function buildTriggerMacroDraft(
  draft: TriggerMacroDraft,
  deps: ComponentMacroDef[],
  activeDoc?: EditorDoc,
  version?: number,
): TriggerMacroDef {
  const seen = new Set<string>();
  const triggers = draft.triggers.map((body) => {
    const localId = body.localId.trim();
    if (!localId) throw new Error('内部触发器 id 不能为空');
    if (localId.includes('/')) throw new Error(`内部触发器 id 不能包含 '/'：${localId}`);
    if (seen.has(localId)) throw new Error(`内部触发器 id 重复：${localId}`);
    seen.add(localId);
    const doc = body.uid === draft.activeUid && activeDoc ? activeDoc : body.doc;
    return buildBody({ ...body, localId }, doc);
  });
  if (triggers.length === 0) throw new Error('至少需要一个内部触发器');
  const dependencies = collectDependencies(draft.triggers, deps);
  return {
    id: draft.id.trim() || 'trigger_macro',
    schemaVersion: draft.schemaVersion || 1,
    version: version ?? draft.version ?? 1,
    kind: 'trigger',
    slots: draft.slots.map((slot) => ({ ...slot })),
    holeDefaults: { ...draft.holeDefaults },
    triggers,
    display: {
      label: draft.label.trim() || '触发器组合',
      when: draft.when.map((segment) => ({ ...segment })),
      then: draft.then.map((segment) => ({ ...segment })),
    },
    ...(dependencies.length > 0 ? { dependencies } : {}),
  };
}

// ---------- 会话 hook ----------

export interface MacroHoleView {
  name: string;
  types: TypeId[];
  type?: TypeId;
  orphan: boolean;
}

export interface TriggerMacroApi {
  draft: TriggerMacroDraft;
  setDraft: (updater: (draft: TriggerMacroDraft) => TriggerMacroDraft) => void;
  editor: EditorState;
  dispatch: (action: EditorAction) => void;
  activeBody: TriggerBodyDraft;
  switchBody: (uid: string) => void;
  addBody: () => void;
  removeBody: (uid: string) => void;
  holes: MacroHoleView[];
  macro: TriggerMacroDef | null;
  issues: EditorIssue[];
  bodyIssues: EditorIssue[];
  buildError: string;
  createHole: () => string;
  setHoleDefault: (name: string, type: TypeId | undefined) => void;
  /** 值区（符号坞）数据契约：参数洞 / 插槽 / 值组件统一在这里编辑 */
  symbolApi: SymbolApi;
  holeInfos: HoleInfo[];
  slotInfos: SlotInfo[];
  valueInfos: ValueInfo[];
  setWhen: (segments: DisplaySegment[]) => void;
  setThen: (segments: DisplaySegment[]) => void;
  build: (version?: number) => TriggerMacroDef;
}

function toEditorIssue(issue: ValidationIssue): EditorIssue {
  return {
    code: issue.code,
    severity: issue.severity === 'error' ? 'error' : 'warning',
    message: issue.message,
    global: true,
  };
}

export function useTriggerMacroDraft(init: TriggerMacroInit): TriggerMacroApi {
  const [draft, setDraft] = useState<TriggerMacroDraft>(init.draft);
  const [deps] = useState<ComponentMacroDef[]>(init.dependencies);
  // 续接草稿里已有的 id（内部触发器 uid + 各宏体节点 uid/cid），
  // 否则新建的内部触发器会拿到与既有触发器相同的 uid，行选中与内容都会串。
  const [allocator] = useState(() => {
    const uids: string[] = [];
    const cids: string[] = [];
    for (const body of init.draft.triggers) {
      uids.push(body.uid);
      const ids = docIds(body.doc);
      uids.push(...ids.uids);
      cids.push(...ids.cids);
    }
    return createSeededAllocator(uids, cids);
  });

  const activeBody = draft.triggers.find((body) => body.uid === draft.activeUid) ?? draft.triggers[0];
  const [editor, setEditor] = useState<EditorState>(() => createEditorState(activeBody.doc, allocator));

  // 编辑器 doc → 会话草稿（保持内部触发器列表同步）
  useEffect(() => {
    setDraft((current) => {
      const target = current.triggers.find((body) => body.uid === current.activeUid);
      if (!target || target.doc === editor.doc) return current;
      return {
        ...current,
        triggers: current.triggers.map((body) =>
          body.uid === current.activeUid ? { ...body, doc: editor.doc } : body,
        ),
      };
    });
  }, [editor.doc]);

  const dispatch = useCallback((action: EditorAction) => {
    setEditor((previous) => editorReducer(previous, action));
  }, []);

  const switchBody = useCallback(
    (uid: string) => {
      const target = draft.triggers.find((body) => body.uid === uid);
      if (!target || uid === draft.activeUid) return;
      setDraft({
        ...draft,
        triggers: draft.triggers.map((body) =>
          body.uid === draft.activeUid ? { ...body, doc: editor.doc } : body,
        ),
        activeUid: uid,
      });
      setEditor(createEditorState(target.doc, allocator));
      // eslint-disable-next-line react-hooks/exhaustive-deps
    },
    [draft, editor.doc],
  );

  const addBody = useCallback(() => {
    const body = emptyBody(allocator, nextLocalId(draft));
    setDraft({ ...draft, triggers: [...draft.triggers, body], activeUid: body.uid });
    setEditor(createEditorState(emptyDoc(), allocator));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allocator, draft]);

  const removeBody = useCallback(
    (uid: string) => {
      if (draft.triggers.length <= 1) return;
      const triggers = draft.triggers.filter((body) => body.uid !== uid);
      const activeUid = draft.activeUid === uid ? triggers[0].uid : draft.activeUid;
      setDraft({ ...draft, triggers, activeUid });
      if (activeUid !== draft.activeUid) {
        setEditor(createEditorState(triggers[0].doc, allocator));
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    },
    [draft],
  );

  const built = useMemo(() => {
    try {
      return { macro: buildTriggerMacroDraft(draft, deps, editor.doc), error: '' };
    } catch (error) {
      return { macro: null, error: error instanceof Error ? error.message : String(error) };
    }
  }, [draft, deps, editor.doc]);

  const holes = useMemo((): MacroHoleView[] => {
    if (!built.macro) {
      return draft.orphanHoles.map((name) => ({ name, types: [], orphan: true }));
    }
    const derived = deriveMacroHoles(built.macro, built.macro.dependencies ?? []).holes;
    const names = new Set(derived.map((hole) => hole.name));
    const orphan = draft.orphanHoles.filter((name) => !names.has(name));
    return [
      ...derived.map((hole) => ({
        name: hole.name,
        types: hole.types,
        ...(hole.types.length > 1 && built.macro?.holeDefaults?.[hole.name]
          ? { type: built.macro.holeDefaults[hole.name] }
          : {}),
        orphan: false,
      })),
      ...orphan.map((name) => ({ name, types: [], orphan: true })),
    ];
  }, [built.macro, draft.orphanHoles]);

  const issues = useMemo((): EditorIssue[] => {
    const list = built.macro ? validateMacroDef(built.macro).map(toEditorIssue) : [];
    if (built.error) {
      list.unshift({ code: 'editor.combo_build', severity: 'error', message: built.error, global: true });
    }
    return list;
  }, [built]);

  const bodyIssues = useMemo(() => {
    const own = `triggers.${activeBody.localId}`;
    return issues.filter(
      (issue) => !issue.message.includes('triggers.') || issue.message.includes(own),
    );
  }, [issues, activeBody.localId]);

  const createHole = useCallback(() => {
    let index = holes.length + 1;
    const used = new Set(holes.map((hole) => hole.name));
    let name = `参数${index}`;
    while (used.has(name)) {
      index += 1;
      name = `参数${index}`;
    }
    setDraft((current) => ({ ...current, orphanHoles: [...current.orphanHoles, name] }));
    return name;
  }, [holes]);

  const setHoleDefault = useCallback((name: string, type: TypeId | undefined) => {
    setDraft((current) => {
      const holeDefaults = { ...current.holeDefaults };
      if (type) holeDefaults[name] = type;
      else delete holeDefaults[name];
      return { ...current, holeDefaults };
    });
  }, []);

  // ---- 值区（符号坞）----
  const bodyRoots = useMemo(() => {
    const roots = [] as EditorDoc['values'];
    if (editor.doc.condition) roots.push(editor.doc.condition);
    for (const entry of editor.doc.effects) if (!isSlotEntry(entry)) roots.push(entry);
    return roots;
  }, [editor.doc]);

  const holeInfos = useMemo(
    () =>
      deriveHolesForRoots(editor.doc, bodyRoots, {
        orphanHoles: draft.orphanHoles,
        holeDefaults: draft.holeDefaults,
      }),
    [bodyRoots, draft.orphanHoles, draft.holeDefaults, editor.doc],
  );

  const slotInfos = useMemo(
    () =>
      deriveSlotInfos(
        draft.slots,
        collectSlotUsageForRoots(editor.doc, bodyRoots),
        displaySlotRefs([...draft.when, ...draft.then]),
      ),
    [bodyRoots, draft.slots, draft.when, draft.then, editor.doc],
  );

  const valueInfos = useMemo(
    () => deriveValuesForRoots(editor.doc, bodyRoots),
    [bodyRoots, editor.doc],
  );

  const renameHole = useCallback(
    (from: string, to: string) => {
      const next = to.trim();
      if (!next || next === from) return;
      dispatch({ type: 'renameHole', from, to: next });
      setDraft((current) => {
        const holeDefaults = { ...current.holeDefaults };
        if (Object.prototype.hasOwnProperty.call(holeDefaults, from)) {
          if (!Object.prototype.hasOwnProperty.call(holeDefaults, next)) holeDefaults[next] = holeDefaults[from];
          delete holeDefaults[from];
        }
        return {
          ...current,
          triggers: current.triggers.map((body) => {
            if (body.uid === current.activeUid) return body;
            const state = editorReducer(createEditorState(body.doc, createDocAllocator(body.doc)), {
              type: 'renameHole',
              from,
              to: next,
            });
            return { ...body, doc: state.doc };
          }),
          when: renameParam(current.when, from, next),
          then: renameParam(current.then, from, next),
          orphanHoles: current.orphanHoles.filter((name) => name !== from),
          holeDefaults,
        };
      });
    },
    [dispatch],
  );

  const newSlot = useCallback(
    (slotKind: 'condition' | 'effect') => {
      let added = '';
      setDraft((current) => {
        const used = new Set(current.slots.map((slot) => slot.name));
        let index = current.slots.length + 1;
        let name = `slot${index}`;
        while (used.has(name)) {
          index += 1;
          name = `slot${index}`;
        }
        added = name;
        return {
          ...current,
          slots: [
            ...current.slots,
            { name, label: `插槽${index}`, slotKind, cardinality: 'list', optional: true },
          ],
        };
      });
      return added;
    },
    [],
  );

  const updateSlot = useCallback((name: string, patch: Partial<SlotDef>) => {
    setDraft((current) => ({
      ...current,
      slots: current.slots.map((slot) => (slot.name === name ? { ...slot, ...patch } : slot)),
    }));
  }, []);

  const removeSlot = useCallback((name: string) => {
    setDraft((current) => ({ ...current, slots: current.slots.filter((slot) => slot.name !== name) }));
  }, []);

  const setWhen = useCallback((segments: DisplaySegment[]) => {
    setDraft((current) => ({ ...current, when: segments }));
  }, []);

  const setThen = useCallback((segments: DisplaySegment[]) => {
    setDraft((current) => ({ ...current, then: segments }));
  }, []);

  const symbolApi = useMemo<SymbolApi>(
    () => ({
      displaySegments: [...draft.when, ...draft.then],
      holes: holeInfos,
      slots: slotInfos,
      values: valueInfos,
      newHole: createHole,
      renameHole,
      removeOrphanHole: (name) =>
        setDraft((current) => ({
          ...current,
          orphanHoles: current.orphanHoles.filter((entry) => entry !== name),
        })),
      setHoleTypeDefault: (name, type) => setHoleDefault(name, type),
      newSlot,
      updateSlot,
      removeSlot,
    }),
    [createHole, draft.when, draft.then, holeInfos, newSlot, removeSlot, renameHole, setHoleDefault, slotInfos, updateSlot, valueInfos],
  );

  const build = useCallback(
    (version?: number) => buildTriggerMacroDraft(draft, deps, editor.doc, version),
    [draft, deps, editor.doc],
  );

  return {
    draft,
    setDraft,
    editor,
    dispatch,
    activeBody,
    switchBody,
    addBody,
    removeBody,
    holes,
    macro: built.macro,
    issues,
    bodyIssues,
    buildError: built.error,
    createHole,
    setHoleDefault,
    symbolApi,
    holeInfos,
    slotInfos,
    valueInfos,
    setWhen,
    setThen,
    build,
  };
}

function nextLocalId(draft: TriggerMacroDraft): string {
  const used = new Set(draft.triggers.map((body) => body.localId));
  let index = draft.triggers.length + 1;
  let id = `T${index}`;
  while (used.has(id)) {
    index += 1;
    id = `T${index}`;
  }
  return id;
}
