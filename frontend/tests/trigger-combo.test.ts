import { describe, expect, it } from 'vitest';
import { createComboWorkspace } from '../src/editor/combo/combo-store';

function setup(kind: 'condition' | 'effect' | 'value' = 'condition') {
  const workspace = createComboWorkspace();
  const store = workspace.store;
  store.getState().resetForNew(kind, '测试组合');
  store.getState().setMeta({ componentName: '测试组件' });
  return store;
}

describe('触发器组合 store', () => {
  it('创建参数后在游离值区生成参数 chip，删除 chip 会自动补充', () => {
    const store = setup();
    const result = store.getState().addParam('x', 'tile');
    expect(result.ok).toBe(true);
    expect(store.getState().params).toHaveLength(1);
    expect(store.getState().freeValues).toHaveLength(1);
    expect(store.getState().freeValues[0]).toMatchObject({ mode: 'param', paramId: 'p1' });

    store.getState().removeFreeValue(0);
    expect(store.getState().freeValues).toHaveLength(1);
    expect(store.getState().freeValues[0]).toMatchObject({ mode: 'param', paramId: 'p1' });
  });

  it('从断言路径参数暴露，并规范化掉原字面值', () => {
    const store = setup();
    store.getState().addNode('condition', 'state_assert', 'cond');
    const node = store.getState().cond[0];
    store.getState().updateNode(node.uid, (n) => {
      n.params.path = 'gamestate.tiles.{tile}.terrain';
      n.params.value = '0';
      n.filterArgs = { tile: '3' };
    });

    const result = store.getState().exposeSlot(
      { kind: 'pathArg', uid: node.uid, key: 'tile' },
      'x',
    );
    expect(result.ok).toBe(true);
    const updated = store.getState().cond[0];
    expect(updated.filterArgs?.tile).toEqual({ mode: 'param', paramId: 'p1' });
    expect(updated.params.path).toBe('gamestate.tiles.{tile}.terrain');

    const logic = store.getState().toLogic();
    const stored = (logic.fragment.nodes as Array<Record<string, unknown>>)[0];
    expect((stored.filterArgs as Record<string, unknown>).tile).toEqual({
      mode: 'param',
      paramId: 'p1',
    });
    // path 模板本身仍在，具体地块字面值不再存在
    expect((stored.params as Record<string, unknown>).path).toContain('{tile}');
  });

  it('从普通组件参数暴露会删除原字面值并保留 refs', () => {
    const store = setup();
    store.getState().addNode('condition', 'phase_start', 'cond');
    const node = store.getState().cond[0];
    // phase_start 的 force 默认是 any；先改成具体座次
    store.getState().updateNode(node.uid, (n) => {
      n.params.force = '2';
    });
    const result = store.getState().exposeSlot(
      { kind: 'nodeParam', uid: node.uid, key: 'force' },
      'y',
    );
    expect(result.ok).toBe(true);
    const updated = store.getState().cond[0];
    expect(updated.refs?.force).toEqual({ mode: 'param', paramId: 'p1' });
    expect(updated.params.force).toBeUndefined();
    expect(store.getState().params[0]).toMatchObject({ name: 'y', type: 'force' });
  });

  it('发布了完整条件组合；未使用的参数或未放入第二区的参数会阻止发布', () => {
    const store = setup();
    store.getState().addNode('condition', 'state_assert', 'cond');
    const node = store.getState().cond[0];
    store.getState().updateNode(node.uid, (n) => {
      n.params.path = 'gamestate.tiles.{tile}.terrain';
      n.params.value = '0';
      n.filterArgs = { tile: '0' };
    });
    store.getState().exposeSlot({ kind: 'pathArg', uid: node.uid, key: 'tile' }, 'x');

    expect(store.getState().validateForPublish()).toContain('还没有放入第二区');
    store.getState().setInput([
      { type: 'text', text: '地形 ' },
      { type: 'param', paramId: 'p1' },
      { type: 'text', text: ' 为平原' },
    ]);
    expect(store.getState().validateForPublish()).toBeNull();

    store.getState().addParam('unused', 'int');
    expect(store.getState().validateForPublish()).toContain('尚未在第一区使用');
  });

  it('删除/取消暴露仍被使用的参数会被阻止', () => {
    const store = setup();
    store.getState().addNode('condition', 'phase_start', 'cond');
    const node = store.getState().cond[0];
    store.getState().exposeSlot({ kind: 'nodeParam', uid: node.uid, key: 'force' }, 'y');
    expect(store.getState().removeParam('p1').ok).toBe(false);
    expect(
      store.getState().unexposeSlot({ kind: 'nodeParam', uid: node.uid, key: 'force' }).ok,
    ).toBe(true);
    expect(store.getState().params).toHaveLength(0);
  });

  it('值组合支持参数作为组合值，并能通过发布校验', () => {
    const store = setup('value');
    store.getState().addParam('v', 'int');
    store.getState().setRootValue({ mode: 'param', paramId: 'p1' });
    store.getState().setInput([
      { type: 'text', text: '数值 ' },
      { type: 'param', paramId: 'p1' },
    ]);
    expect(store.getState().validateForPublish()).toBeNull();
    const logic = store.getState().toLogic();
    expect(logic.combo_kind).toBe('value');
    expect((logic.fragment.value as Record<string, unknown>).mode).toBe('param');
  });

  it('组件原生参数（比较符/预期值）可作为第二区候选并暴露', () => {
    const store = setup();
    store.getState().addNode('condition', 'state_assert', 'cond');
    const node = store.getState().cond[0];
    store.getState().updateNode(node.uid, (n) => {
      n.params.path = 'gamestate.turn';
      n.params.cmp = '=';
      n.params.value = '2';
      n.params.value_mode = 'literal';
    });

    const slots = store.getState().collectExposableSlots();
    const cmpSlot = slots.find((s) => s.ref.kind === 'nodeParam' && s.ref.key === 'cmp');
    const valueSlot = slots.find((s) => s.ref.kind === 'assertValue');
    expect(cmpSlot).toMatchObject({ type: 'compare', current: '=' });
    expect(valueSlot).toMatchObject({ type: 'int', current: '2' });

    expect(store.getState().exposeSlot(cmpSlot!.ref, '比较').ok).toBe(true);
    expect(store.getState().exposeSlot(valueSlot!.ref, '预期值').ok).toBe(true);
    const updated = store.getState().cond[0];
    expect(updated.refs?.cmp).toEqual({ mode: 'param', paramId: 'p1' });
    expect(updated.params.cmp).toBeUndefined();
    expect(updated.specialValues?.value).toEqual({ mode: 'param', paramId: 'p2' });
    expect(updated.params.value).toBeUndefined();

    store.getState().setInput([
      { type: 'text', text: '回合 ' },
      { type: 'param', paramId: 'p1' },
      { type: 'param', paramId: 'p2' },
    ]);
    expect(store.getState().validateForPublish()).toBeNull();

    const stored = (store.getState().toLogic().fragment.nodes as Array<Record<string, unknown>>)[0];
    expect((stored.params as Record<string, unknown>).cmp).toBeUndefined();
    expect((stored.params as Record<string, unknown>).value).toBeUndefined();
    expect((stored.refs as Record<string, unknown>).cmp).toEqual({
      mode: 'param',
      paramId: 'p1',
    });
  });

  it('只暴露比较符、不填预期值时也允许发布（比较符可能是 changed）', () => {
    const store = setup();
    store.getState().addNode('condition', 'state_assert', 'cond');
    const node = store.getState().cond[0];
    store.getState().updateNode(node.uid, (n) => {
      n.params.path = 'gamestate.turn';
      n.params.cmp = '=';
      n.params.value = '';
      n.params.value_mode = 'literal';
    });
    const cmpSlot = store
      .getState()
      .collectExposableSlots()
      .find((s) => s.ref.kind === 'nodeParam' && s.ref.key === 'cmp');
    expect(store.getState().exposeSlot(cmpSlot!.ref, '比较').ok).toBe(true);
    store.getState().setInput([{ type: 'param', paramId: 'p1' }]);
    expect(store.getState().validateForPublish()).toBeNull();
  });

  it('collectExposableSlots 能列出断言路径参数与预期值', () => {
    const store = setup();
    store.getState().addNode('condition', 'state_assert', 'cond');
    const node = store.getState().cond[0];
    store.getState().updateNode(node.uid, (n) => {
      n.params.path = 'gamestate.tiles.{tile}.terrain';
      n.params.value = '0';
      n.filterArgs = { tile: '0' };
    });
    const slots = store.getState().collectExposableSlots();
    expect(slots.some((s) => s.ref.kind === 'pathArg' && s.ref.key === 'tile')).toBe(true);
    expect(slots.some((s) => s.ref.kind === 'assertValue')).toBe(true);
  });
});
