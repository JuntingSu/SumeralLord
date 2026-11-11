// 编辑器的 bool 值组件（A/B）与 if 条件/效果组件。
import { describe, expect, it } from 'vitest';
import { defOf } from '../src/editor/legacy/catalog';
import { makeTriggerEnv } from './helpers/trigger-env';

describe('编辑器 bool 值组件与 if', () => {
  it('dslToNode 反解条件 if 的 then/else', () => {
    const { model } = makeTriggerEnv();
    const node = model.dslToNode(
      {
        op: 'if',
        cid: 'c9',
        test: true,
        then: { op: 'turn_start', turn: 1 },
        else: { op: 'turn_start', turn: 2 },
      },
      'condition',
    );
    expect(node.kind).toBe('condition');
    expect(node.op).toBe('if');
    expect(node.cid).toBe('c9');
    expect(node.params.test).toBe('true');
    expect(node.children[0]?.op).toBe('turn_start');
    expect(node.elseChildren?.[0]?.op).toBe('turn_start');
  });

  it('dslToNode 反解效果 if 的 then/else 数组', () => {
    const { model } = makeTriggerEnv();
    const node = model.dslToNode(
      {
        op: 'if',
        test: false,
        then: [{ op: 'remove_soldier', tile: 0 }],
        else: [{ op: 'remove_soldier', tile: 1 }],
      },
      'effect',
    );
    expect(node.kind).toBe('effect');
    expect(node.params.test).toBe('false');
    expect(node.children[0]?.op).toBe('remove_soldier');
    expect(node.elseChildren?.[0]?.op).toBe('remove_soldier');
  });

  it('A：bool 引用构建为 ref_bool', () => {
    const { state, model, build } = makeTriggerEnv();
    const c1 = model.newNode('turn_start', 'condition');
    c1.cid = 'c1';
    c1.params.turn = '1';
    const setFog = model.newNode('set_fog', 'effect');
    setFog.params.enabled = 'true';
    setFog.refs = { enabled: { mode: 'boolRef', cid: 'c1' } };
    state.cond = [c1];
    state.eff = [setFog];
    const trigger = build.buildTrigger() as Record<string, any>;
    expect(trigger.effects[0].refs.enabled).toEqual({ ref_bool: 'c1' });
  });

  it('B：内联条件构建为 condition 值', () => {
    const { state, model, build } = makeTriggerEnv();
    const setFog = model.newNode('set_fog', 'effect');
    setFog.params.enabled = 'true';
    setFog.refs = {
      enabled: {
        mode: 'boolCond',
        dsl: { op: 'state_assert', path: 'gamestate.turn', cmp: '=', value: 1 },
      },
    };
    const turn = model.newNode('turn_start', 'condition');
    turn.params.turn = '1';
    state.cond = [turn];
    state.eff = [setFog];
    const trigger = build.buildTrigger() as Record<string, any>;
    expect(trigger.effects[0].refs.enabled.condition.op).toBe('state_assert');
  });

  it('条件 if 的 test 可以接 B，then 多条件折叠为 and', () => {
    const { state, model, build } = makeTriggerEnv();
    const ifNode = model.newNode('if', 'condition');
    ifNode.params.test = 'true';
    ifNode.refs = {
      test: {
        mode: 'boolCond',
        dsl: { op: 'state_assert', path: 'gamestate.turn', cmp: '=', value: 1 },
      },
    };
    const t1 = model.newNode('turn_start', 'condition');
    t1.params.turn = '1';
    const t2 = model.newNode('turn_start', 'condition');
    t2.params.turn = '2';
    ifNode.children = [t1, t2];
    const remove = model.newNode('remove_soldier', 'effect');
    remove.params.tile = '0';
    state.cond = [ifNode];
    state.eff = [remove];
    const trigger = build.buildTrigger() as Record<string, any>;
    expect(trigger.when.op).toBe('if');
    expect(trigger.when.refs.test.condition.op).toBe('state_assert');
    expect(trigger.when.then.op).toBe('and');
    expect(trigger.when.then.items).toHaveLength(2);
  });

  it('效果 if 构建嵌套效果', () => {
    const { state, model, build } = makeTriggerEnv();
    const ifNode = model.newNode('if', 'effect');
    ifNode.params.test = 'true';
    const child = model.newNode('remove_soldier', 'effect');
    child.params.tile = '0';
    ifNode.children = [child];
    const turn = model.newNode('turn_start', 'condition');
    turn.params.turn = '1';
    state.cond = [turn];
    state.eff = [ifNode];
    const trigger = build.buildTrigger() as Record<string, any>;
    expect(trigger.effects[0].op).toBe('if');
    expect(trigger.effects[0].then[0].op).toBe('remove_soldier');
  });

  it('目录中存在条件/效果 if 定义', () => {
    expect(defOf('condition', 'if')?.branches).toEqual({ then: 'condition', else: 'condition' });
    expect(defOf('effect', 'if')?.branches).toEqual({ then: 'effect', else: 'effect' });
  });
});
