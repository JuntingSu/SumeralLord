// P2 契约：默认实例 round-trip、patch/multi-type/list 的规范化形状。
import { describe, expect, it } from 'vitest';
import {
  allComponents,
  componentToJson,
  defaultComponentNode,
  normalizeComponentNode,
  normalizeTriggerDef,
  parseComponentNode,
  parseTriggerDef,
} from '../src/trigger/index.js';
import type { ComponentDef, ComponentNodeObject, TriggerDefV4 } from '../src/trigger/index.js';
import { DEMO_MAP_VIEW } from './fixtures/trigger-v4/demo.js';

const generateId = (kind: 'text' | 'var') => `${kind}_1`;

function defaultNode(def: ComponentDef): ComponentNodeObject {
  return defaultComponentNode(def, {
    map: DEMO_MAP_VIEW,
    context: def.allowedIn.includes('map') ? 'map' : 'terrain',
    generateId,
  });
}

function defOf(family: 'condition' | 'effect' | 'value', op: string): ComponentDef {
  const def = allComponents().find((item) => item.family === family && item.op === op);
  if (!def) throw new Error(`missing ${family}:${op}`);
  return def;
}

describe('序列化 round-trip', () => {
  it('已废弃的 anchor 字段在解析时丢弃', () => {
    const parsed = parseTriggerDef({
      id: 't_anchor',
      when: { op: 'turn_start', params: {} },
      effects: [],
      anchor: 7,
    } as unknown as TriggerDefV4);
    expect((parsed as unknown as Record<string, unknown>).anchor).toBeUndefined();
    expect((normalizeTriggerDef(parsed) as unknown as Record<string, unknown>).anchor).toBeUndefined();
  });

  it('每个 op 的默认实例规范化后 JSON 稳定', () => {
    for (const def of allComponents()) {
      const normalized = normalizeComponentNode(defaultNode(def), def);
      const json = componentToJson(normalized);
      const parsed = parseComponentNode(json) as ComponentNodeObject;
      const again = normalizeComponentNode(parsed, def);
      expect(componentToJson(again), `${def.family}:${def.op}`).toBe(json);
    }
  });

  it('patch 组嵌套在 params.patch', () => {
    const def = defOf('effect', 'update_soldier');
    const node = normalizeComponentNode(defaultNode(def), def);
    const patch = node.params.patch;
    expect(patch?.kind).toBe('patch');
    if (patch?.kind === 'patch') {
      expect(Object.keys(patch.fields).sort()).toEqual(['movement', 'owner', 'strength']);
      expect(patch.fields.strength).toEqual({ kind: 'modifier', modifier: 'unchanged' });
    }
  });

  it('多类型字面量保留 type 标签', () => {
    const def = defOf('effect', 'show_text');
    const node = normalizeComponentNode(defaultNode(def), def);
    expect(node.params.placement).toEqual({ kind: 'literal', type: 'position', value: 2 });
  });

  it('state_assert 默认实例补出 path 与预期值', () => {
    const def = defOf('condition', 'state_assert');
    const node = normalizeComponentNode(defaultNode(def), def);
    expect(node.params.path).toEqual({ kind: 'literal', value: 'gamestate.turn' });
    expect(node.params.value).toEqual({ kind: 'literal', value: 0 });
    expect(node.params.args).toBeUndefined();
  });

  it('列表参数保留 List 标签', () => {
    const setTurnOrder = normalizeComponentNode(defaultNode(defOf('effect', 'set_turn_order')), defOf('effect', 'set_turn_order'));
    expect(setTurnOrder.params.order).toEqual({ kind: 'literal', type: 'List<seat>', value: [] });

    const listValue = normalizeComponentNode(defaultNode(defOf('value', 'list_value')), defOf('value', 'list_value'));
    expect(listValue.params.items).toEqual({ kind: 'literal', type: 'List<int>', value: [] });
  });

  it('ref_value 只保留 cid 字面量', () => {
    const def = defOf('value', 'ref_value');
    const node = normalizeComponentNode(defaultNode(def), def);
    expect(node.params.cid).toEqual({ kind: 'literal', value: 'v1' });
  });

  it('未激活参数在规范化时被移除', () => {
    const gated: ComponentDef = {
      op: 'gated',
      family: 'condition',
      allowedIn: ['map'],
      params: [
        { key: 'a', type: { kind: 'static', accepted: ['bool'] } },
        {
          key: 'b',
          type: { kind: 'static', accepted: ['int'] },
          activeWhen: { eq: { param: 'a', value: true } },
        },
      ],
      provides: { bool: true },
      display: { label: 'gated', template: [] },
      evaluate: () => true,
    };
    const off = normalizeComponentNode(
      { op: 'gated', params: { a: { kind: 'literal', value: false }, b: { kind: 'literal', value: 5 } } },
      gated,
    );
    expect(off.params.b).toBeUndefined();
    expect(off.params.a).toEqual({ kind: 'literal', value: false });

    const on = normalizeComponentNode(
      { op: 'gated', params: { a: { kind: 'literal', value: true }, b: { kind: 'literal', value: 5 } } },
      gated,
    );
    expect(on.params.b).toEqual({ kind: 'literal', value: 5 });
  });

  it('结构解析拒绝缺少 op 的节点', () => {
    expect(() => parseComponentNode({ params: {} })).toThrow();
  });
});
