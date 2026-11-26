// 编辑器 reducer：文档变更、选择/焦点、拖拽语义、undo/redo（快照最多 50 步）。
import type { AddTarget } from '../model/focus';
import type { DragPayload, DropTarget } from '../model/dnd';
import {
  cloneNode,
  findNode,
  findValueMaster,
  insertSlotChild,
  isComponentNode,
  isMacroNode,
  isValueReferenced,
  removeUid,
  setParamAt,
  valueRefStub,
  walkDoc,
} from '../model/nodes';
import {
  createAllocator,
  type EditorDoc,
  type EditorFocus,
  type EditorNode,
  type EditorParam,
  type UidAllocator,
} from '../model/types';

const HISTORY_LIMIT = 50;

export interface EditorState {
  doc: EditorDoc;
  focus: EditorFocus;
  hint: string;
  hintError: boolean;
  past: EditorDoc[];
  future: EditorDoc[];
  ids: UidAllocator;
}

export type EditorAction =
  | { type: 'reset'; doc: EditorDoc; ids?: UidAllocator }
  | { type: 'setFocus'; focus: EditorFocus }
  | { type: 'setHint'; text: string; error?: boolean }
  | { type: 'insertNode'; node: EditorNode; target: AddTarget; values?: EditorNode[] }
  | { type: 'removeNode'; uid: string }
  | { type: 'copyNode'; uid: string }
  | { type: 'setParam'; uid: string; path: string; value: EditorParam | undefined }
  | { type: 'attachValue'; nodeUid: string; path: string; valueUid: string }
  | { type: 'detachParam'; nodeUid: string; path: string; fallback?: EditorParam }
  | {
      type: 'setStatePath';
      uid: string;
      path: string;
      /** 新路径的参数默认值；换路径后旧 args 一律丢弃 */
      args?: Record<string, EditorParam>;
      /** state_assert 的预期值默认（按新路径类型） */
      value?: EditorParam;
    }
  | { type: 'setSlotRef'; nodeUid: string; slot: string; name: string | null }
  /** 去掉整段条件的插槽占位 */
  | { type: 'clearConditionSlot' }
  /** 去掉效果区某条插槽占位 */
  | { type: 'removeSlotEntry'; uid: string }
  | { type: 'renameHole'; from: string; to: string }
  | { type: 'selectValue'; uid: string; trail?: string[] }
  | { type: 'setMacros'; macros: EditorDoc['macros'] }
  | { type: 'drop'; payload: DragPayload; target: DropTarget }
  | { type: 'undo' }
  | { type: 'redo' };

export function cloneDoc(doc: EditorDoc): EditorDoc {
  return JSON.parse(JSON.stringify(doc)) as EditorDoc;
}

export function createEditorState(doc: EditorDoc, ids?: UidAllocator): EditorState {
  return {
    doc,
    focus: null,
    hint: '',
    hintError: false,
    past: [],
    future: [],
    ids: ids ?? createAllocator(),
  };
}

function withDoc(state: EditorState, doc: EditorDoc, focus?: EditorFocus): EditorState {
  const past = [...state.past, state.doc];
  if (past.length > HISTORY_LIMIT) past.splice(0, past.length - HISTORY_LIMIT);
  return {
    ...state,
    doc,
    focus: focus === undefined ? state.focus : focus,
    past,
    future: [],
  };
}

function hint(state: EditorState, text: string, error = true): EditorState {
  return { ...state, hint: text, hintError: error };
}

function ownerOf(doc: EditorDoc, uid: string): EditorNode | undefined {
  return findValueMaster(doc, uid) ?? findNode(doc, uid);
}

function ensureMaster(doc: EditorDoc, node: EditorNode, ids: UidAllocator, assignCid: boolean): EditorNode {
  const master = findValueMaster(doc, node.uid) ?? node;
  if (assignCid && isComponentNode(master) && !master.cid) master.cid = ids.nextCid();
  if (!doc.values.some((entry) => entry.uid === master.uid)) doc.values.push(master);
  return master;
}

function clampIndex(index: number, length: number): number {
  return Math.max(0, Math.min(index, length));
}

function renameHoleInParams(
  params: Record<string, EditorParam>,
  from: string,
  to: string,
): void {
  for (const param of Object.values(params)) {
    if (param.kind === 'hole' && param.name === from) param.name = to;
    else if (param.kind === 'patch' || param.kind === 'args') {
      renameHoleInParams(param.fields, from, to);
    }
  }
}

function fixFocus(focus: EditorFocus, doc: EditorDoc): EditorFocus {
  if (!focus) return null;
  if ('nodeUid' in focus && !findNode(doc, focus.nodeUid)) return null;
  if (focus.kind === 'effectArea') {
    return { kind: 'effectArea', index: clampIndex(focus.index, doc.effects.length) };
  }
  if (focus.kind === 'valueParam') {
    const owner = ownerOf(doc, focus.nodeUid);
    if (!owner) return null;
    return focus;
  }
  return focus;
}

function focusForTarget(target: AddTarget): EditorFocus {
  switch (target.kind) {
    case 'conditionRoot':
      return { kind: 'conditionArea' };
    case 'effect':
      return { kind: 'effectArea', index: target.index };
    case 'slot':
      return target.slotKind === 'condition'
        ? { kind: 'conditionSlot', nodeUid: target.nodeUid, slot: target.slot }
        : { kind: 'effectSlot', nodeUid: target.nodeUid, slot: target.slot };
    case 'param':
      return null;
    case 'free':
      return { kind: 'free' };
    case 'values':
      return { kind: 'valueList' };
  }
}

function focusForDropTarget(target: DropTarget): EditorFocus {
  switch (target.kind) {
    case 'conditionRoot':
      return { kind: 'conditionArea' };
    case 'conditionSlot':
      return { kind: 'conditionSlot', nodeUid: target.nodeUid, slot: target.slot };
    case 'effectGap':
      return { kind: 'effectArea', index: target.index };
    case 'effectSlot':
      return { kind: 'effectSlot', nodeUid: target.nodeUid, slot: target.slot };
    case 'valueParam':
      return { kind: 'valueParam', nodeUid: target.nodeUid, paramPath: target.path, accepted: target.accepted };
    case 'free':
      return { kind: 'free' };
    case 'valueList':
      return { kind: 'valueList' };
  }
}

function insertNodeAt(doc: EditorDoc, node: EditorNode, target: AddTarget, ids: UidAllocator): string | null {
  switch (target.kind) {
    case 'conditionRoot':
      doc.condition = node;
      return null;
    case 'effect':
      doc.effects.splice(clampIndex(target.index, doc.effects.length), 0, node);
      return null;
    case 'slot': {
      const parent = ownerOf(doc, target.nodeUid);
      if (!parent) return '找不到父组件';
      insertSlotChild(parent, target.slot, node, target.index);
      return null;
    }
    case 'param': {
      const owner = ownerOf(doc, target.nodeUid);
      if (!owner) return '找不到参数宿主';
      if (node.kind === 'macro') {
        setParamAt(owner, target.path, { kind: 'value', node });
        return null;
      }
      const master = ensureMaster(doc, node, ids, false);
      setParamAt(owner, target.path, valueRefStub(master));
      return null;
    }
    case 'free':
      doc.free.push(node);
      return null;
    case 'values': {
      const master = ensureMaster(doc, node, ids, true);
      doc.selection = { valueUid: master.uid, valueTrail: [master.uid] };
      return null;
    }
  }
}

function removeNodeFromDoc(doc: EditorDoc, uid: string): boolean {
  if (doc.values.some((node) => node.uid === uid) && isValueReferenced(doc, uid)) return false;
  const removed = removeUid(doc, uid);
  if (doc.selection.valueUid === uid) {
    doc.selection = { valueUid: null, valueTrail: [] };
  } else if (doc.selection.valueTrail.includes(uid)) {
    const index = doc.selection.valueTrail.indexOf(uid);
    const trail = doc.selection.valueTrail.slice(0, index);
    doc.selection = { valueUid: trail[trail.length - 1] ?? null, valueTrail: trail };
  }
  return removed;
}

function copyIntoDoc(doc: EditorDoc, uid: string, ids: UidAllocator): string | null {
  const master = findValueMaster(doc, uid);
  if (master) {
    const copy = cloneNode(master, ids, true);
    if (isComponentNode(copy) && !copy.cid) copy.cid = ids.nextCid();
    doc.values.push(copy);
    doc.selection = { valueUid: copy.uid, valueTrail: [copy.uid] };
    return null;
  }
  const source = findNode(doc, uid);
  if (!source) return '找不到要复制的组件';
  const copy = cloneNode(source, ids, false);
  const effectIndex = doc.effects.findIndex((node) => node.uid === uid);
  if (effectIndex >= 0) {
    doc.effects.splice(effectIndex + 1, 0, copy);
    return null;
  }
  doc.free.push(copy);
  return null;
}

export function editorReducer(state: EditorState, action: EditorAction): EditorState {
  switch (action.type) {
    case 'reset':
      return createEditorState(action.doc, action.ids ?? createAllocator());

    case 'setFocus':
      return { ...state, focus: action.focus };

    case 'setHint':
      return { ...state, hint: action.text, hintError: action.error === true };

    case 'insertNode': {
      const doc = cloneDoc(state.doc);
      for (const value of action.values ?? []) ensureMaster(doc, value, state.ids, false);
      const error = insertNodeAt(doc, action.node, action.target, state.ids);
      if (error) return hint(state, error);
      const focus = action.target.kind === 'param' ? state.focus : focusForTarget(action.target);
      return withDoc(state, doc, focus);
    }

    case 'removeNode': {
      const doc = cloneDoc(state.doc);
      if (!removeNodeFromDoc(doc, action.uid)) {
        return hint(state, '该值仍被参数引用，先解除引用再删除');
      }
      return withDoc(state, doc, fixFocus(state.focus, doc));
    }

    case 'copyNode': {
      const doc = cloneDoc(state.doc);
      const error = copyIntoDoc(doc, action.uid, state.ids);
      if (error) return hint(state, error);
      return withDoc(state, doc, { kind: 'valueList' });
    }

    case 'setParam': {
      const doc = cloneDoc(state.doc);
      const owner = ownerOf(doc, action.uid);
      if (!owner) return hint(state, '找不到参数宿主');
      let next = action.value;
      if (next?.kind === 'value' && !isMacroNode(next.node)) {
        const master = ensureMaster(doc, next.node, state.ids, false);
        next = valueRefStub(master);
      }
      setParamAt(owner, action.path, next);
      return withDoc(state, doc);
    }

    case 'attachValue': {
      const doc = cloneDoc(state.doc);
      const owner = ownerOf(doc, action.nodeUid);
      const master = findValueMaster(doc, action.valueUid);
      if (!owner || !master) return hint(state, '找不到要附加的值');
      if (isComponentNode(master) && !master.cid) master.cid = state.ids.nextCid();
      setParamAt(owner, action.path, valueRefStub(master));
      return withDoc(state, doc);
    }

    case 'detachParam': {
      const doc = cloneDoc(state.doc);
      const owner = ownerOf(doc, action.nodeUid);
      if (!owner) return hint(state, '找不到参数宿主');
      setParamAt(owner, action.path, action.fallback);
      return withDoc(state, doc);
    }

    case 'setStatePath': {
      const doc = cloneDoc(state.doc);
      const owner = ownerOf(doc, action.uid);
      if (!owner) return hint(state, '找不到组件');
      if (!isComponentNode(owner)) return hint(state, '宏节点不支持状态路径');
      setParamAt(owner, 'path', { kind: 'literal', type: 'statePath', value: action.path });
      if (action.args) setParamAt(owner, 'args', { kind: 'args', fields: action.args });
      else setParamAt(owner, 'args', undefined);
      setParamAt(owner, 'value', action.value);
      return withDoc(state, doc);
    }

    case 'setSlotRef': {
      const doc = cloneDoc(state.doc);
      const owner = ownerOf(doc, action.nodeUid);
      if (!owner) return hint(state, '找不到组件');
      if (action.name) owner.slots[action.slot] = { kind: 'slotRef', name: action.name };
      else delete owner.slots[action.slot];
      return withDoc(state, doc);
    }

    case 'clearConditionSlot': {
      if (!state.doc.conditionSlot) return state;
      const doc = cloneDoc(state.doc);
      doc.conditionSlot = null;
      return withDoc(state, doc, { kind: 'conditionArea' });
    }

    case 'removeSlotEntry': {
      const doc = cloneDoc(state.doc);
      const index = doc.effects.findIndex(
        (entry) => 'kind' in entry && entry.kind === 'slotEntry' && entry.uid === action.uid,
      );
      if (index < 0) return state;
      doc.effects.splice(index, 1);
      return withDoc(state, doc, fixFocus(state.focus, doc));
    }

    case 'renameHole': {
      if (!action.to.trim() || action.from === action.to) return state;
      const doc = cloneDoc(state.doc);
      walkDoc(doc, (node) => renameHoleInParams(node.params, action.from, action.to));
      return withDoc(state, doc);
    }

    case 'selectValue': {
      const trail = action.trail ?? [action.uid];
      return {
        ...state,
        doc: { ...state.doc, selection: { valueUid: action.uid, valueTrail: trail } },
        focus: { kind: 'valueList' },
      };
    }

    case 'setMacros': {
      return { ...state, doc: { ...state.doc, macros: action.macros } };
    }

    case 'drop': {
      const doc = cloneDoc(state.doc);
      const { payload, target } = action;

      // 新符号：参数洞 / 槽引用 / 组件库模板
      if (payload.kind === 'hole') {
        if (target.kind !== 'valueParam') return hint(state, '参数只能放入参数位');
        const owner = ownerOf(doc, target.nodeUid);
        if (!owner) return hint(state, '找不到参数宿主');
        setParamAt(owner, target.path, { kind: 'hole', name: payload.name });
        return withDoc(state, doc);
      }
      if (payload.kind === 'slotRef') {
        if (target.kind === 'conditionRoot') {
          if (payload.slotKind !== 'condition') return hint(state, '只有条件插槽能占位整段条件');
          doc.condition = null;
          doc.conditionSlot = payload.name;
          return withDoc(state, doc, { kind: 'conditionArea' });
        }
        if (target.kind === 'effectGap') {
          if (payload.slotKind !== 'effect') return hint(state, '只有效果插槽能占位一条效果');
          doc.effects.splice(target.index, 0, {
            kind: 'slotEntry',
            uid: state.ids.nextUid(),
            name: payload.name,
          });
          return withDoc(state, doc, { kind: 'effectArea', index: target.index });
        }
        if (target.kind === 'conditionSlot' || target.kind === 'effectSlot') {
          const owner = ownerOf(doc, target.nodeUid);
          if (!owner) return hint(state, '找不到插槽宿主');
          owner.slots[target.slot] = { kind: 'slotRef', name: payload.name };
          return withDoc(state, doc, focusForDropTarget(target));
        }
        if (target.kind === 'valueParam') {
          const owner = ownerOf(doc, target.nodeUid);
          if (!owner) return hint(state, '找不到参数宿主');
          setParamAt(owner, target.path, { kind: 'slotRef', name: payload.name });
          return withDoc(state, doc);
        }
        return hint(state, '插槽只能放入槽位或参数位');
      }
      if (payload.kind === 'template') {
        for (const value of payload.values ?? []) ensureMaster(doc, value, state.ids, false);
        const node = cloneNode(payload.node, state.ids, true);
        const addTarget: AddTarget | null =
          target.kind === 'conditionRoot'
            ? { kind: 'conditionRoot' }
            : target.kind === 'conditionSlot'
              ? { kind: 'slot', nodeUid: target.nodeUid, slot: target.slot, slotKind: 'condition' }
              : target.kind === 'effectGap'
                ? { kind: 'effect', index: target.index }
                : target.kind === 'effectSlot'
                  ? { kind: 'slot', nodeUid: target.nodeUid, slot: target.slot, slotKind: 'effect' }
                  : target.kind === 'valueParam'
                    ? { kind: 'param', nodeUid: target.nodeUid, path: target.path }
                    : target.kind === 'valueList'
                      ? { kind: 'values' }
                      : { kind: 'free' };
        const error = insertNodeAt(doc, node, addTarget, state.ids);
        if (error) return hint(state, error);
        return withDoc(state, doc, focusForDropTarget(target));
      }

      const sourceTree = payload.kind === 'node' ? findNode(state.doc, payload.uid) : undefined;
      if (payload.kind === 'node' && !sourceTree) return hint(state, '找不到拖拽源');

      // 源解除
      if (payload.kind === 'value') {
        if (payload.fromParam) {
          const owner = ownerOf(doc, payload.fromParam.ownerUid);
          if (owner) setParamAt(owner, payload.fromParam.path, undefined);
        }
      } else if (payload.kind === 'node') {
        removeUid(doc, payload.uid);
      }

      // 目标写入
      if (payload.kind === 'value') {
        if (target.kind === 'valueParam') {
          const owner = ownerOf(doc, target.nodeUid);
          const master = findValueMaster(doc, payload.uid);
          if (!owner || !master) return hint(state, '无法附加该值');
          if (isComponentNode(master) && !master.cid) master.cid = state.ids.nextCid();
          setParamAt(owner, target.path, valueRefStub(master));
        }
        // free / valueList：只解除，值仍留在值库
        return withDoc(state, doc, focusForDropTarget(target));
      }

      if (target.kind === 'free') {
        if (sourceTree) doc.free.push(sourceTree);
        return withDoc(state, doc, { kind: 'free' });
      }
      if (target.kind === 'valueList') return hint(state, '条件/效果不能放入值列表');

      const addTarget: AddTarget =
        target.kind === 'conditionRoot'
          ? { kind: 'conditionRoot' }
          : target.kind === 'conditionSlot'
            ? { kind: 'slot', nodeUid: target.nodeUid, slot: target.slot, slotKind: 'condition' }
            : target.kind === 'effectGap'
              ? { kind: 'effect', index: target.index }
              : target.kind === 'effectSlot'
                ? { kind: 'slot', nodeUid: target.nodeUid, slot: target.slot, slotKind: 'effect' }
                : { kind: 'free' };
      const error = insertNodeAt(doc, sourceTree as EditorNode, addTarget, state.ids);
      if (error) return hint(state, error);
      return withDoc(state, doc, focusForTarget(addTarget));
    }

    case 'undo': {
      const previous = state.past[state.past.length - 1];
      if (!previous) return state;
      return {
        ...state,
        doc: previous,
        past: state.past.slice(0, -1),
        future: [state.doc, ...state.future].slice(0, HISTORY_LIMIT),
        focus: fixFocus(state.focus, previous),
      };
    }

    case 'redo': {
      const next = state.future[0];
      if (!next) return state;
      return {
        ...state,
        doc: next,
        past: [...state.past, state.doc].slice(-HISTORY_LIMIT),
        future: state.future.slice(1),
        focus: fixFocus(state.focus, next),
      };
    }
  }
}
