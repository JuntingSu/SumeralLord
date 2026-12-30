// 列表值：参数声明即 List<T>（编辑器据此启用列表控件），输出/绑定/默认值一致。
import { describe, expect, it } from 'vitest';
import {
  defaultComponentNode,
  evalTypeExpr,
  getComponent,
  validateDocumentV4,
} from '../src/trigger/index.js';
import type { ComponentNode, LiteralValue, TriggerDocumentV4 } from '../src/trigger/index.js';

function docWith(effects: ComponentNode[]): TriggerDocumentV4 {
  return {
    trigger_schema_version: 4,
    triggers: [
      {
        id: 't1',
        when: { op: 'turn_start', params: { turn: { kind: 'literal', value: 1 } } },
        effects,
        priority: 0,
        once: false,
        repeatable: false,
      },
    ],
  };
}

function codes(effects: ComponentNode[]): string[] {
  return validateDocumentV4(docWith(effects), { context: 'map' }).map((item) => item.code);
}

function listValue(type: string, value: LiteralValue[]): ComponentNode {
  return { op: 'list_value', params: { items: { kind: 'literal', type, value } } };
}

describe('list_value 规格', () => {
  it('参数声明 List<T>，默认实例带同一个标签', () => {
    const def = getComponent('value', 'list_value');
    if (!def) throw new Error('missing list_value');
    const items = def.params[0];
    expect(items.type).toEqual({
      kind: 'static',
      accepted: expect.arrayContaining(['List<int>', 'List<string>', 'List<seat>']),
      defaultType: 'List<int>',
    });
    expect(defaultComponentNode(def, { context: 'map' }).params.items).toEqual({
      kind: 'literal',
      type: 'List<int>',
      value: [],
    });
  });

  it('输出就是参数声明的列表类型', () => {
    const def = getComponent('value', 'list_value');
    if (!def || def.family !== 'value') throw new Error('missing list_value');
    expect(evalTypeExpr(def.provides.value, { types: { items: 'List<seat>' } })).toBe('List<seat>');
  });
});

describe('list_value 绑定', () => {
  it('非空列表进 List 槽', () => {
    expect(
      codes([
        {
          op: 'set_turn_order',
          params: { order: { kind: 'value', node: listValue('List<seat>', [1, 2]) } },
        },
      ]),
    ).toEqual([]);
  });

  it('空列表进 List 槽（元素类型由标签决定）', () => {
    expect(
      codes([
        {
          op: 'set_turn_order',
          params: { order: { kind: 'value', node: listValue('List<seat>', []) } },
        },
      ]),
    ).toEqual([]);
  });

  it('列表升格进标量槽', () => {
    expect(
      codes([
        {
          op: 'show_text',
          params: {
            text_id: { kind: 'literal', value: 't1' },
            text: { kind: 'value', node: listValue('List<string>', ['a', 'b']) },
            placement: { kind: 'literal', value: 2 },
          },
        },
      ]),
    ).toEqual([]);
  });

  it('标量参数接受 List<T>（逐项升格）', () => {
    expect(
      codes([
        {
          op: 'spawn_soldier',
          params: {
            tile: { kind: 'literal', value: 0 },
            force: { kind: 'literal', type: 'List<seat>', value: [1, 2] },
            strength: { kind: 'literal', value: 1 },
            movement: { kind: 'literal', value: false },
          },
        },
      ]),
    ).toEqual([]);
  });

  it('标量参数拒绝 List<List<T>>（只接受 T 或 List<T>）', () => {
    expect(
      codes([
        {
          op: 'spawn_soldier',
          params: {
            tile: { kind: 'literal', value: 0 },
            force: { kind: 'literal', type: 'List<List<seat>>', value: [[1], [2]] },
            strength: { kind: 'literal', value: 1 },
            movement: { kind: 'literal', value: false },
          },
        },
      ]),
    ).toContain('trigger.instance.list_shape');
  });

  it('List<T> 参数接受 List<List<T>>（自己升格一次）', () => {
    expect(
      codes([
        {
          op: 'set_turn_order',
          params: { order: { kind: 'literal', type: 'List<List<seat>>', value: [[1, 2], [2, 1]] } },
        },
      ]),
    ).not.toContain('trigger.instance.list_shape');
  });

  it('List<T> 参数拒绝 List<List<List<T>>>', () => {
    expect(
      codes([
        {
          op: 'set_turn_order',
          params: { order: { kind: 'literal', type: 'List<List<List<seat>>>', value: [[[1, 2]]] } },
        },
      ]),
    ).toContain('trigger.instance.list_shape');
  });

  it('元素类型与槽位不一致时报错', () => {
    expect(
      codes([
        {
          op: 'set_turn_order',
          params: { order: { kind: 'value', node: listValue('List<string>', ['a']) } },
        },
      ]),
    ).toContain('trigger.instance.value_type');
  });

  it('元素本身是值组件时仍按列表类型绑定', () => {
    expect(
      codes([
        {
          op: 'set_turn_order',
          params: {
            order: {
              kind: 'value',
              node: {
                op: 'list_value',
                params: {
                  items: { kind: 'value', node: listValue('List<seat>', [1, 2]) },
                },
              },
            },
          },
        },
      ]),
    ).toEqual([]);
  });
});
