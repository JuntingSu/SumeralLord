// 值 chip 摘要：状态/前态/引用/列表/变量/条件值/转换。
import { describe, expect, it } from 'vitest';
import type { ComponentNode } from '@dl/shared';
import { valueSummary } from '../src/editor/trigger/registry/value-summary';

const literal = (value: unknown, type?: string) =>
  ({ kind: 'literal' as const, ...(type ? { type } : {}), value } as never);

describe('值 chip 摘要', () => {
  it('状态值与前态', () => {
    const node: ComponentNode = {
      op: 'state_value',
      params: { path: literal('gamestate.tiles.{tile}.terrain', 'statePath') },
    };
    expect(valueSummary(node)).toBe('状态 gamestate.tiles.{tile}.terrain');
    const before: ComponentNode = {
      op: 'state_value',
      params: {
        path: literal('gamestate.tiles.{tile}.terrain', 'statePath'),
        at: literal('before', 'stateAt'),
      },
    };
    expect(valueSummary(before)).toContain('前态');
  });

  it('引用 / 列表 / 变量 / 条件值', () => {
    expect(valueSummary({ op: 'ref_value', params: { cid: literal('c1') } })).toBe('引用 c1');
    expect(valueSummary({ op: 'list_value', params: { items: literal([], 'List<int>') } })).toBe('空列表');
    expect(valueSummary({ op: 'list_value', params: { items: literal([1, 2], 'List<int>') } })).toBe('列表 1、2');
    expect(valueSummary({ op: 'variable_value', params: { var_id: literal('v1') } })).toBe('变量 v1');
    expect(valueSummary({ op: 'condition_value', params: {} })).toBe('条件值');
  });

  it('转换与普通值组件', () => {
    expect(valueSummary({ op: 'as_terrain', params: { source: literal(3) } })).toContain('地形');
    expect(valueSummary({ op: 'current_player', params: {} })).toBe('当前玩家');
    expect(valueSummary({ kind: 'macro', macroId: 'm', version: 2, params: {} })).toBe('宏 m@2');
  });
});
