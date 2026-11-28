// 拖拽合法性、移动语义与 undo。
import { describe, expect, it } from 'vitest';
import { canDrop, type DropContext, type DropTarget } from '../../src/editor/trigger/editor/model/dnd';
import { getParamAt } from '../../src/editor/trigger/editor/model/nodes';
import type { EditorComponentNode, EditorDoc } from '../../src/editor/trigger/editor/model/types';
import { createAllocator } from '../../src/editor/trigger/editor/model/types';
import { createEditorState, editorReducer } from '../../src/editor/trigger/editor/state/editor-reducer';

function component(
  uid: string,
  family: 'condition' | 'effect' | 'value',
  op: string,
  params: EditorComponentNode['params'] = {},
  cid?: string,
): EditorComponentNode {
  return { kind: 'component', uid, family, op, params, slots: {}, ...(cid ? { cid } : {}) };
}

function makeDoc(): EditorDoc {
  return {
    condition: component('c1', 'condition', 'turn_start', {
      turn: { kind: 'literal', type: 'int', value: 1 },
    }),
    effects: [
      component('e1', 'effect', 'spawn_soldier', {
        tile: { kind: 'literal', type: 'tile', value: 3 },
        force: { kind: 'literal', type: 'seat', value: 1 },
        strength: { kind: 'literal', type: 'int', value: 2 },
      }),
      component('e2', 'effect', 'show_text', {
        text_id: { kind: 'literal', value: 'intro' },
        text: { kind: 'literal', value: 'hi' },
        placement: { kind: 'literal', type: 'position', value: 2 },
      }),
    ],
    free: [component('f1', 'effect', 'end_game', {})],
    values: [
      component('v1', 'value', 'current_player', {}, 'v1'),
      component('v2', 'value', 'state_value', {
        path: { kind: 'literal', value: 'gamestate.turn' },
        args: { kind: 'args', fields: {} },
      }, 'v2'),
    ],
    macros: [],
    selection: { valueUid: 'v1', valueTrail: ['v1'] },
  };
}

function ctx(doc: EditorDoc): DropContext {
  return { doc, macros: [], allowMacros: true };
}

describe('canDrop', () => {
  const doc = makeDoc();

  it('条件/效果按区域 family 过滤', () => {
    const condition = { kind: 'node', uid: 'c1', family: 'condition', source: 'condition' } as const;
    const effect = { kind: 'node', uid: 'f1', family: 'effect', source: 'free' } as const;
    expect(canDrop(condition, { kind: 'conditionRoot' }, ctx(doc))).toBe(true);
    expect(canDrop(effect, { kind: 'conditionRoot' }, ctx(doc))).toBe(false);
    expect(canDrop(effect, { kind: 'effectGap', index: 0 }, ctx(doc))).toBe(true);
    expect(canDrop(condition, { kind: 'effectGap', index: 0 }, ctx(doc))).toBe(false);
  });

  it('值参数按输出类型匹配', () => {
    const value = { kind: 'value', uid: 'v1' } as const;
    expect(
      canDrop(value, { kind: 'valueParam', nodeUid: 'e1', path: 'force', accepted: ['seat'] }, ctx(doc)),
    ).toBe(true);
    expect(
      canDrop(value, { kind: 'valueParam', nodeUid: 'e1', path: 'tile', accepted: ['tile'] }, ctx(doc)),
    ).toBe(false);
  });

  it('值只能落到参槽/游离/值列表', () => {
    const value = { kind: 'value', uid: 'v1' } as const;
    expect(canDrop(value, { kind: 'free' }, ctx(doc))).toBe(true);
    expect(canDrop(value, { kind: 'valueList' }, ctx(doc))).toBe(true);
    expect(canDrop(value, { kind: 'conditionRoot' }, ctx(doc))).toBe(false);
  });

  it('macro 禁止时 node payload 不接收', () => {
    const docWithMacro = makeDoc();
    docWithMacro.effects.push({
      kind: 'macro',
      uid: 'm1',
      macroId: 'm',
      version: 1,
      params: {},
      slots: {},
    });
    const payload = { kind: 'node', uid: 'm1', family: 'effect', source: 'effects' } as const;
    expect(canDrop(payload, { kind: 'effectGap', index: 0 }, ctx(docWithMacro))).toBe(true);
    expect(
      canDrop(payload, { kind: 'effectGap', index: 0 }, { doc: docWithMacro, macros: [], allowMacros: false }),
    ).toBe(false);
  });
});

describe('reducer drop / attach / undo', () => {
  it('结构内移动效果并记录 undo', () => {
    const doc = makeDoc();
    const state = createEditorState(doc, createAllocator());
    const next = editorReducer(state, {
      type: 'drop',
      payload: { kind: 'node', uid: 'e1', family: 'effect', source: 'effects' },
      target: { kind: 'effectGap', index: 2 },
    });
    expect(next.doc.effects.map((node) => node.uid).slice(-1)).toEqual(['e1']);
    expect(next.doc.effects).toHaveLength(2);
    const undone = editorReducer(next, { type: 'undo' });
    expect(undone.doc.effects.map((node) => node.uid)).toEqual(['e1', 'e2']);
  });

  it('结构 → 游离区', () => {
    const doc = makeDoc();
    const state = createEditorState(doc, createAllocator());
    const next = editorReducer(state, {
      type: 'drop',
      payload: { kind: 'node', uid: 'e2', family: 'effect', source: 'effects' },
      target: { kind: 'free' },
    });
    expect(next.doc.effects.map((node) => node.uid)).toEqual(['e1']);
    expect(next.doc.free.map((node) => node.uid)).toContain('e2');
  });

  it('值附加到参数槽并解除', () => {
    const doc = makeDoc();
    const ids = createAllocator(['v1', 'v2']);
    let state = createEditorState(doc, ids);
    state = editorReducer(state, { type: 'attachValue', nodeUid: 'e1', path: 'force', valueUid: 'v1' });
    const attached = state.doc.effects[0];
    expect(getParamAt(attached, 'force')?.kind).toBe('value');

    state = editorReducer(state, {
      type: 'detachParam',
      nodeUid: 'e1',
      path: 'force',
      fallback: { kind: 'literal', type: 'seat', value: 1 },
    });
    expect(getParamAt(state.doc.effects[0], 'force')?.kind).toBe('literal');
  });

  it('删除被引用值会被拒绝', () => {
    const doc = makeDoc();
    doc.effects[0].params.force = {
      kind: 'value',
      node: { kind: 'component', uid: 'v1', family: 'value', op: 'current_player', params: {}, slots: {} },
    };
    const state = createEditorState(doc, createAllocator(['v1', 'v2']));
    const next = editorReducer(state, { type: 'removeNode', uid: 'v1' });
    expect(next.doc.values.some((value) => value.uid === 'v1')).toBe(true);
    expect(next.hintError).toBe(true);
  });

  it('条件根卡片可以删除（清空条件区）', () => {
    const doc = makeDoc();
    const state = createEditorState(doc, createAllocator(['v1', 'v2']));
    const next = editorReducer(state, { type: 'removeNode', uid: 'c1' });
    expect(next.doc.condition).toBeNull();
    expect(next.hintError).toBe(false);
  });

  it('条件区被插槽占位时，放入条件会接管条件区', () => {
    const doc = makeDoc();
    doc.condition = null;
    doc.conditionSlot = 'cond';
    const state = createEditorState(doc, createAllocator([]));
    const next = editorReducer(state, {
      type: 'insertNode',
      node: component('c9', 'condition', 'turn_start', {}),
      target: { kind: 'conditionRoot' },
    });
    expect(next.doc.condition?.uid).toBe('c9');
    expect(next.doc.conditionSlot).toBeNull();
  });

  it('新增节点后可 undo/redo', () => {
    const doc = makeDoc();
    let state = createEditorState(doc, createAllocator(['v1', 'v2']));
    const effect = component('e3', 'effect', 'end_game', {});
    state = editorReducer(state, { type: 'insertNode', node: effect, target: { kind: 'effect', index: 0 } });
    expect(state.doc.effects.map((node) => node.uid)).toEqual(['e3', 'e1', 'e2']);
    state = editorReducer(state, { type: 'undo' });
    expect(state.doc.effects.map((node) => node.uid)).toEqual(['e1', 'e2']);
    state = editorReducer(state, { type: 'redo' });
    expect(state.doc.effects.map((node) => node.uid)).toEqual(['e3', 'e1', 'e2']);
  });
});

export type { DropTarget };

describe('插槽占位拖入当/则区域', () => {
  it('条件插槽可以占位整段条件，效果插槽不行', () => {
    const ctx: DropContext = { doc: makeDoc(), macros: [], allowMacros: true };
    expect(canDrop({ kind: 'slotRef', name: 's1', slotKind: 'condition' }, { kind: 'conditionRoot' }, ctx)).toBe(true);
    expect(canDrop({ kind: 'slotRef', name: 's1', slotKind: 'effect' }, { kind: 'conditionRoot' }, ctx)).toBe(false);
  });

  it('效果插槽可以占位一条效果', () => {
    const ctx: DropContext = { doc: makeDoc(), macros: [], allowMacros: true };
    expect(canDrop({ kind: 'slotRef', name: 's2', slotKind: 'effect' }, { kind: 'effectGap', index: 1 }, ctx)).toBe(true);
    expect(canDrop({ kind: 'slotRef', name: 's2', slotKind: 'condition' }, { kind: 'effectGap', index: 1 }, ctx)).toBe(false);
  });

  it('drop 后写入 conditionSlot / slotEntry，并可撤销', () => {
    const ids = createAllocator();
    let state = createEditorState(makeDoc(), ids);
    state = editorReducer(state, {
      type: 'drop',
      payload: { kind: 'slotRef', name: 's1', slotKind: 'condition' },
      target: { kind: 'conditionRoot' },
    });
    expect(state.doc.condition).toBeNull();
    expect(state.doc.conditionSlot).toBe('s1');

    state = editorReducer(state, {
      type: 'drop',
      payload: { kind: 'slotRef', name: 's2', slotKind: 'effect' },
      target: { kind: 'effectGap', index: 1 },
    });
    const entry = state.doc.effects[1];
    expect('kind' in entry && entry.kind === 'slotEntry' ? entry.name : null).toBe('s2');
    expect(state.doc.effects).toHaveLength(3);

    const slotUid = 'kind' in entry && entry.kind === 'slotEntry' ? entry.uid : '';
    state = editorReducer(state, { type: 'removeSlotEntry', uid: slotUid });
    expect(state.doc.effects).toHaveLength(2);

    state = editorReducer(state, { type: 'clearConditionSlot' });
    expect(state.doc.conditionSlot).toBeNull();
  });
});
