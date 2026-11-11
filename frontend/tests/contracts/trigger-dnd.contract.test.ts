import { describe, expect, it } from 'vitest';
import { canDropNode } from '../../src/editor/trigger/dnd';

const cond = { uid: 1, kind: 'condition' as const };
const eff = { uid: 2, kind: 'effect' as const };
const andGroup = { op: 'and', uid: 10, children: [{ uid: 1 }] };
const notGroup = { op: 'not', uid: 11, children: [{ uid: 3 }] };

describe('触发器拖拽/嵌套契约', () => {
  it('条件区只接受条件，效果区只接受效果', () => {
    expect(canDropNode('cond', cond).ok).toBe(true);
    expect(canDropNode('cond', eff)).toMatchObject({ ok: false, reason: '条件区只能放条件组件' });
    expect(canDropNode('eff', eff).ok).toBe(true);
    expect(canDropNode('eff', cond)).toMatchObject({ ok: false, reason: '效果区只能放效果组件' });
  });

  it('游离区接受任意组件', () => {
    expect(canDropNode('free', cond).ok).toBe(true);
    expect(canDropNode('free', eff).ok).toBe(true);
  });

  it('条件组只接受条件，且不能放入自身/子节点', () => {
    expect(canDropNode('group', cond, andGroup).ok).toBe(true);
    expect(canDropNode('group', eff, andGroup).ok).toBe(false);
    expect(canDropNode('group', { uid: 10, kind: 'condition' }, andGroup).ok).toBe(false);
    expect(
      canDropNode('group', { uid: 1, kind: 'condition' }, andGroup, () => true),
    ).toMatchObject({ ok: false, reason: '不能放入自己的子节点' });
  });

  it('not 组只能有一个不同子节点', () => {
    expect(canDropNode('group', { uid: 3, kind: 'condition' }, notGroup).ok).toBe(true);
    expect(canDropNode('group', cond, notGroup)).toMatchObject({
      ok: false,
      reason: '「不满足」只能包含一个条件',
    });
  });

  it('if 分支只接受同类型组件，且不能放入自身', () => {
    const ifGroup = {
      op: 'if',
      uid: 20,
      kind: 'condition' as const,
      children: [],
      elseChildren: [],
    };
    expect(canDropNode('ifThen', cond, ifGroup).ok).toBe(true);
    expect(canDropNode('ifElse', cond, ifGroup).ok).toBe(true);
    expect(canDropNode('ifThen', eff, ifGroup)).toMatchObject({
      ok: false,
      reason: '条件分支只能放条件组件',
    });
    expect(canDropNode('ifThen', { uid: 20, kind: 'condition' }, ifGroup)).toMatchObject({
      ok: false,
      reason: '不能放入自身',
    });
  });
});
