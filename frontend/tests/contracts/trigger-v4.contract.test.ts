// P5/P8 前端契约：v4 注册表、控件覆盖、级联与草稿 round-trip。
import { describe, expect, it } from 'vitest';
import { NAMED_TYPES, TYPE_IDS, allComponents, getComponent } from '@dl/shared';
import { canFill } from '../../src/editor/trigger/registry/cascade';
import { formatDisplay } from '../../src/editor/trigger/registry/display';
import { getWidget } from '../../src/editor/trigger/registry/widgets';
import { fromTriggerDef } from '../../src/editor/trigger/editor/model/from-shared';
import { buildTriggerDef } from '../../src/editor/trigger/editor/model/to-shared';
import { createAllocator } from '../../src/editor/trigger/editor/model/types';

describe('v4 编辑器契约', () => {
  it('52 个组件与控件注册完整', () => {
    expect(allComponents()).toHaveLength(52);
    for (const id of TYPE_IDS) {
      expect(getWidget(NAMED_TYPES[id].widget), id).toBeDefined();
    }
  });

  it('级联：seat 值可进入 int/owner，不可进入 tile', () => {
    const def = getComponent('value', 'current_player');
    if (!def) throw new Error('missing current_player');
    expect(canFill(def, ['int'])).toBe(true);
    expect(canFill(def, ['owner'])).toBe(true);
    expect(canFill(def, ['tile'])).toBe(false);
  });

  it('display 模板可渲染', () => {
    const def = getComponent('effect', 'show_text');
    if (!def) throw new Error('missing show_text');
    const resolver = {
      param: (key: string) => (key === 'placement' ? '右上' : '欢迎'),
      list: () => '',
      patch: () => '',
      slot: () => '',
    };
    expect(formatDisplay(def.display, resolver)).toBe('在 右上 显示id为欢迎的文本欢迎');
    expect(formatDisplay(def.display, { ...resolver, firstUse: () => false })).toBe(
      '在 右上 显示id为欢迎的文本',
    );
  });

  it('ComponentNode ⇄ 编辑器模型 round-trip', () => {
    const node = {
      op: 'spawn_soldier',
      params: {
        tile: { kind: 'literal' as const, value: 3 },
        force: { kind: 'literal' as const, value: 1 },
        strength: { kind: 'literal' as const, value: 2 },
        movement: { kind: 'literal' as const, value: false },
      },
    };
    const def = {
      id: 'roundtrip',
      when: { op: 'turn_start', params: { turn: { kind: 'literal' as const, type: 'int', value: 1 } } },
      effects: [node],
    };
    const doc = fromTriggerDef(def, createAllocator());
    const out = buildTriggerDef(doc, { id: 'roundtrip', priority: 0, once: false, repeatable: false });
    expect(out.effects[0]).toEqual(node);
  });

  it('地形规则只暴露 terrain 上下文的组件', () => {
    const terrainCondition = getComponent('condition', 'soldier_enter');
    const terrainEffect = getComponent('effect', 'spawn_soldier');
    if (!terrainCondition || !terrainEffect) throw new Error('missing terrain ops');
    expect(terrainCondition.allowedIn).toEqual(['terrain']);
    expect(terrainEffect.allowedIn).toContain('terrain');
    expect(getComponent('effect', 'set_terrain')?.allowedIn).not.toContain('terrain');
  });
});
