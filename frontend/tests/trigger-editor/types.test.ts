// 编辑器模型测试：shared ⇄ EditorDoc 转换、宏、hole/slotRef 拒绝。
import { describe, expect, it } from 'vitest';
import type { MacroDef, TriggerDefV4 } from '@dl/shared';
import { fromTriggerDef, fromMacroDef, EditorBuildError } from '../../src/editor/trigger/editor/model/from-shared';
import { buildMacroDef, buildTriggerDef } from '../../src/editor/trigger/editor/model/to-shared';
import { createAllocator, type EditorDoc, type EditorNode } from '../../src/editor/trigger/editor/model/types';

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
          force: {
            kind: 'value',
            node: { op: 'ref_value', params: { cid: { kind: 'literal', type: 'valueCid', value: 'v1' } } },
          },
          strength: { kind: 'literal', type: 'int', value: 2 },
        },
      },
    ],
    components: [
      {
        cid: 'v1',
        node: {
          op: 'next_after_player',
          params: { of: { kind: 'literal', type: 'seat', value: 1 } },
        },
      },
    ],
  };
}

describe('TriggerDefV4 ⇄ EditorDoc', () => {
  it('保留 cid 值库并把 ref_value 目标写回 components', () => {
    const doc = fromTriggerDef(baseDef(), createAllocator(['v1']));
    expect(doc.condition?.op).toBe('turn_start');
    expect(doc.values.some((value) => value.cid === 'v1' && value.op === 'next_after_player')).toBe(true);

    const out = buildTriggerDef(doc, { id: 't1', priority: 0, once: false, repeatable: false });
    expect(out.components).toHaveLength(1);
    expect(out.components?.[0].cid).toBe('v1');
    expect(out.components?.[0].node.op).toBe('next_after_player');
    const force = out.effects[0].params.force;
    expect(force.kind === 'value' && force.node.op).toBe('ref_value');
    expect(JSON.stringify(out)).not.toContain('"uid"');
  });

  it('丢弃 free 与未引用值', () => {
    const doc = fromTriggerDef(baseDef(), createAllocator(['v1']));
    doc.free.push(valueNode('free_value', 'free'));
    doc.values.push(valueNode('orphan', 'v2'));
    const out = buildTriggerDef(doc, { id: 't1', priority: 0, once: false, repeatable: false });
    expect(out.components?.map((entry) => entry.cid)).toEqual(['v1']);
  });

  it('缺失条件时抛出明确错误', () => {
    const doc = fromTriggerDef(baseDef(), createAllocator(['v1']));
    doc.condition = null;
    expect(() => buildTriggerDef(doc, { id: 't1', priority: 0, once: false, repeatable: false })).toThrow(
      EditorBuildError,
    );
  });

  it('地图/地形拒绝 hole 与 slotRef', () => {
    const doc = fromTriggerDef(baseDef(), createAllocator(['v1']));
    const effect = doc.effects[0] as EditorNode;
    effect.params.force = { kind: 'hole', name: 'target' };
    expect(() => buildTriggerDef(doc, { id: 't1', priority: 0, once: false, repeatable: false })).toThrow(
      /不支持宏参数洞/,
    );
  });
});

function valueNode(op: string, cid?: string): EditorNode {
  const node: EditorNode = { kind: 'component', uid: `n-${op}-${Math.random()}`, family: 'value', op, params: {}, slots: {} };
  if (cid) node.cid = cid;
  return node;
}

const macroDef: MacroDef = {
  id: 'm1',
  schemaVersion: 1,
  version: 3,
  kind: 'component',
  family: 'effect',
  slots: [{ name: 'body', slotKind: 'effect', cardinality: 'list' }],
  holeDefaults: { text: 'string' },
  body: {
    op: 'show_text',
    params: {
      text_id: { kind: 'hole', name: 'text' },
      text: { kind: 'hole', name: 'text' },
      placement: { kind: 'literal', type: 'position', value: 2 },
    },
    slots: { body: { kind: 'slotRef', name: 'body' } },
  },
  display: {
    label: '显示文本',
    template: [
      { kind: 'text', text: '显示文本' },
      { kind: 'param', key: 'text' },
    ],
  },
};

describe('MacroDef ⇄ EditorDoc', () => {
  it('保留 hole、slotRef 与 display', () => {
    const { doc, meta } = fromMacroDef(macroDef, createAllocator());
    expect(meta.version).toBe(3);
    expect(meta.kind).toBe('component');
    const out = buildMacroDef(doc, meta);
    expect(out.id).toBe('m1');
    expect(out.version).toBe(3);
    expect(out.body).toEqual(macroDef.body);
    expect(out.display).toEqual(macroDef.display);
  });

  it('空主体抛错', () => {
    const { doc, meta } = fromMacroDef(macroDef, createAllocator());
    doc.effects = [];
    expect(() => buildMacroDef(doc, meta)).toThrow(EditorBuildError);
  });
});

export type { EditorDoc };
