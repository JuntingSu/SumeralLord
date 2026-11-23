// 序列化裁剪：free 丢弃、未引用值丢弃、cid、宏 hole/slotRef。
import { describe, expect, it } from 'vitest';
import type { TriggerDefV4 } from '@dl/shared';
import { fromTriggerDef, fromMacroDef } from '../../src/editor/trigger/editor/model/from-shared';
import { buildMacroDef, buildTriggerDef } from '../../src/editor/trigger/editor/model/to-shared';
import { getParamAt } from '../../src/editor/trigger/editor/model/nodes';
import { createAllocator, type EditorComponentNode, type EditorNode } from '../../src/editor/trigger/editor/model/types';
import { createEditorState, editorReducer } from '../../src/editor/trigger/editor/state/editor-reducer';

function node(
  uid: string,
  family: 'condition' | 'effect' | 'value',
  op: string,
  params: EditorComponentNode['params'] = {},
): EditorComponentNode {
  return { kind: 'component', uid, family, op, params, slots: {} };
}

function baseDef(): TriggerDefV4 {
  return {
    id: 't1',
    when: {
      op: 'turn_start',
      params: { turn: { kind: 'literal', type: 'int', value: 1 } },
    },
    effects: [
      {
        op: 'spawn_soldier',
        params: {
          tile: { kind: 'literal', type: 'tile', value: 3 },
          force: { kind: 'literal', type: 'seat', value: 1 },
          strength: { kind: 'literal', type: 'int', value: 2 },
        },
      },
    ],
  };
}

describe('serialize', () => {
  it('值库新建即分配 cid，附加写 ref stub', () => {
    const doc = fromTriggerDef(baseDef(), createAllocator());
    const ids = createAllocator();
    let state = createEditorState(doc, ids);
    const value = node('v9', 'value', 'current_player');
    state = editorReducer(state, { type: 'insertNode', node: value, target: { kind: 'values' } });
    const master = state.doc.values.find((entry) => entry.uid === 'v9') as EditorComponentNode;
    expect(master.cid).toBe('v1');
    state = editorReducer(state, {
      type: 'attachValue',
      nodeUid: state.doc.effects[0].uid,
      path: 'force',
      valueUid: 'v9',
    });
    const param = getParamAt(state.doc.effects[0], 'force');
    expect(param?.kind).toBe('value');
    if (param?.kind === 'value') expect(param.node.uid).toBe('v9');
  });

  it('ref_value 目标进入 components，inline 复制不带 cid', () => {
    const doc = fromTriggerDef(baseDef(), createAllocator());
    const master: EditorNode = {
      kind: 'component',
      uid: 'v1',
      family: 'value',
      op: 'current_player',
      cid: 'v1',
      params: {},
      slots: {},
    };
    doc.values = [master];
    doc.effects[0].params.force = {
      kind: 'value',
      node: {
        kind: 'component',
        uid: 'ref1',
        family: 'value',
        op: 'ref_value',
        params: { cid: { kind: 'literal', type: 'valueCid', value: 'v1' } },
        slots: {},
      },
    };
    const out = buildTriggerDef(doc, { id: 't1', priority: 0, once: false, repeatable: false });
    expect(out.components).toHaveLength(1);
    expect(out.components?.[0].cid).toBe('v1');
    expect(out.components?.[0].node).toEqual({ op: 'current_player', params: {} });
  });

  it('free 与未引用值不序列化', () => {
    const doc = fromTriggerDef(baseDef(), createAllocator());
    doc.free.push(node('f1', 'effect', 'end_game'));
    doc.values.push(node('v5', 'value', 'current_player'));
    const out = buildTriggerDef(doc, { id: 't1', priority: 0, once: false, repeatable: false });
    expect(out.components).toBeUndefined();
    expect(JSON.stringify(out)).not.toContain('end_game');
    expect(JSON.stringify(out)).not.toContain('v5');
  });

  it('宏序列化保留 hole', () => {
    const macro = {
      id: 'm1',
      schemaVersion: 1,
      version: 2,
      kind: 'component' as const,
      family: 'condition' as const,
      slots: [],
      body: {
        op: 'state_assert',
        params: {
          path: { kind: 'literal' as const, value: 'gamestate.turn' },
          cmp: { kind: 'literal' as const, value: '>=' },
          value: { kind: 'hole' as const, name: 'value' },
        },
      },
      display: {
        label: '断言',
        template: [
          { kind: 'text' as const, text: '断言' },
          { kind: 'param' as const, key: 'value' },
        ],
      },
    };
    const { doc, meta } = fromMacroDef(macro, createAllocator());
    expect(doc.condition).not.toBeNull();
    const out = buildMacroDef(doc, meta);
    expect(out.body).toEqual(macro.body);
  });

  it('宏序列化保留 slotRef', () => {
    const macro = {
      id: 'm2',
      schemaVersion: 1,
      version: 1,
      kind: 'component' as const,
      family: 'condition' as const,
      slots: [{ name: 'items', slotKind: 'condition' as const, cardinality: 'list' as const }],
      body: {
        op: 'and',
        params: {},
        slots: { items: { kind: 'slotRef' as const, name: 'items' } },
      },
      display: { label: '全部满足', template: [{ kind: 'text' as const, text: '全部满足' }] },
    };
    const { doc, meta } = fromMacroDef(macro, createAllocator());
    const out = buildMacroDef(doc, meta);
    expect(out.body).toEqual(macro.body);
  });

  it('条件为空时不产生 def', () => {
    const doc = fromTriggerDef(baseDef(), createAllocator());
    doc.condition = null;
    expect(() => buildTriggerDef(doc, { id: 't1', priority: 0, once: false, repeatable: false })).toThrow();
  });
});
