// `+` 焦点目标解析：规范 3.3 六种优先级。
import { describe, expect, it } from 'vitest';
import { getComponent } from '@dl/shared';
import { resolveAddTarget, sameFocus, type AddProfile } from '../../src/editor/trigger/editor/model/focus';
import type { EditorFocus } from '../../src/editor/trigger/editor/model/types';

const condition = getComponent('condition', 'turn_start');
const effect = getComponent('effect', 'show_text');
const valueCurrentPlayer = getComponent('value', 'current_player');

function defOrThrow(def: typeof condition) {
  if (!def) throw new Error('missing component');
  return def;
}

const profile: AddProfile = { families: ['condition', 'effect', 'value'], allowMacros: true };

describe('resolveAddTarget', () => {
  it('无焦点：条件/效果进游离区，值进值列表', () => {
    expect(resolveAddTarget(null, 'condition', defOrThrow(condition), [], profile).target).toEqual({ kind: 'free' });
    expect(resolveAddTarget(null, 'effect', defOrThrow(effect), [], profile).target).toEqual({ kind: 'free' });
    expect(resolveAddTarget(null, 'value', defOrThrow(valueCurrentPlayer), [], profile).target).toEqual({
      kind: 'values',
    });
  });

  it('条件区焦点只收条件', () => {
    const focus: EditorFocus = { kind: 'conditionArea' };
    expect(resolveAddTarget(focus, 'condition', defOrThrow(condition), [], profile).target).toEqual({
      kind: 'conditionRoot',
    });
    expect(resolveAddTarget(focus, 'effect', defOrThrow(effect), [], profile).disabled).toBe(true);
    expect(resolveAddTarget(focus, 'value', defOrThrow(valueCurrentPlayer), [], profile).disabled).toBe(true);
  });

  it('条件区已有条件时，新增条件不替换而是放入游离区', () => {
    const focus: EditorFocus = { kind: 'conditionArea' };
    const filled: AddProfile = { ...profile, hasCondition: true };
    const result = resolveAddTarget(focus, 'condition', defOrThrow(condition), [], filled);
    expect(result.target).toEqual({ kind: 'free' });
    expect(result.notice).toBe(true);
    expect(result.reason).toBeTruthy();
  });

  it('条件 slot 焦点落到该 slot', () => {
    const focus: EditorFocus = { kind: 'conditionSlot', nodeUid: 'n1', slot: 'items' };
    expect(resolveAddTarget(focus, 'condition', defOrThrow(condition), [], profile).target).toEqual({
      kind: 'slot',
      nodeUid: 'n1',
      slot: 'items',
      slotKind: 'condition',
    });
  });

  it('效果区焦点按 index 插入', () => {
    const focus: EditorFocus = { kind: 'effectArea', index: 2 };
    expect(resolveAddTarget(focus, 'effect', defOrThrow(effect), [], profile).target).toEqual({
      kind: 'effect',
      index: 2,
    });
    expect(resolveAddTarget(focus, 'condition', defOrThrow(condition), [], profile).disabled).toBe(true);
  });

  it('值参数焦点：类型匹配直接填参', () => {
    const focus: EditorFocus = {
      kind: 'valueParam',
      nodeUid: 'n1',
      paramPath: 'force',
      accepted: ['int', 'seat'],
    };
    const result = resolveAddTarget(focus, 'value', defOrThrow(valueCurrentPlayer), ['int', 'seat'], profile);
    expect(result.target).toEqual({ kind: 'param', nodeUid: 'n1', path: 'force' });
    expect(result.mismatch).toBeUndefined();
  });

  it('值参数焦点：类型不匹配落值列表并提示', () => {
    const focus: EditorFocus = { kind: 'valueParam', nodeUid: 'n1', paramPath: 'tile', accepted: ['tile'] };
    const result = resolveAddTarget(focus, 'value', defOrThrow(valueCurrentPlayer), ['tile'], profile);
    expect(result.target).toEqual({ kind: 'values' });
    expect(result.mismatch).toBe(true);
  });

  it('值参数焦点拒绝条件/效果类别', () => {
    const focus: EditorFocus = { kind: 'valueParam', nodeUid: 'n1', paramPath: 'x', accepted: ['int'] };
    expect(resolveAddTarget(focus, 'condition', defOrThrow(condition), ['int'], profile).disabled).toBe(true);
    expect(resolveAddTarget(focus, 'effect', defOrThrow(effect), ['int'], profile).disabled).toBe(true);
  });

  it('profile.families 范围外拒绝', () => {
    const macroProfile = { families: ['effect'] as const, allowMacros: false };
    expect(resolveAddTarget(null, 'condition', defOrThrow(condition), [], macroProfile).disabled).toBe(true);
  });

  it('宏节点没有 def 时按 accepted 非空直接填参', () => {
    const focus: EditorFocus = { kind: 'valueParam', nodeUid: 'n1', paramPath: 'force', accepted: ['seat'] };
    expect(resolveAddTarget(focus, 'value', undefined, ['seat'], profile).target).toEqual({
      kind: 'param',
      nodeUid: 'n1',
      path: 'force',
    });
  });

  it('component 宏达到根数上限后拒绝新增效果', () => {
    const single: AddProfile = { ...profile, maxEffects: 1, effectCount: 1 };
    expect(resolveAddTarget(null, 'effect', defOrThrow(effect), [], single).disabled).toBe(true);
    const empty: AddProfile = { ...profile, maxEffects: 1, effectCount: 0 };
    expect(resolveAddTarget(null, 'effect', defOrThrow(effect), [], empty).disabled).toBeUndefined();
  });
});

describe('sameFocus', () => {
  it('同类同位置视为同一焦点', () => {
    expect(sameFocus({ kind: 'conditionArea' }, { kind: 'conditionArea' })).toBe(true);
    expect(sameFocus({ kind: 'free' }, { kind: 'free' })).toBe(true);
    expect(sameFocus({ kind: 'effectArea', index: 1 }, { kind: 'effectArea', index: 1 })).toBe(true);
    expect(
      sameFocus(
        { kind: 'conditionSlot', nodeUid: 'n1', slot: 'items' },
        { kind: 'conditionSlot', nodeUid: 'n1', slot: 'items' },
      ),
    ).toBe(true);
  });

  it('位置或类别不同则不是同一焦点', () => {
    expect(sameFocus({ kind: 'effectArea', index: 1 }, { kind: 'effectArea', index: 2 })).toBe(false);
    expect(
      sameFocus(
        { kind: 'conditionSlot', nodeUid: 'n1', slot: 'items' },
        { kind: 'conditionSlot', nodeUid: 'n2', slot: 'items' },
      ),
    ).toBe(false);
    expect(sameFocus({ kind: 'free' }, { kind: 'valueList' })).toBe(false);
    expect(sameFocus(null, { kind: 'free' })).toBe(false);
  });
});
