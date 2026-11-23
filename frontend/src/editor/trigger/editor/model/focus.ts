// `+` 目标解析：唯一由显式 EditorFocus 决定，不读 DOM 焦点。
import type { ComponentDef, ComponentFamily, TypeId } from '@dl/shared';
import { canFill } from '../../registry/cascade';
import type { EditorFocus } from './types';

export type AddTarget =
  | { kind: 'conditionRoot' }
  | { kind: 'slot'; nodeUid: string; slot: string; slotKind: 'condition' | 'effect'; index?: number }
  | { kind: 'effect'; index: number }
  | { kind: 'param'; nodeUid: string; path: string }
  | { kind: 'free' }
  | { kind: 'values' };

export interface AddResolution {
  target: AddTarget;
  /** 值类型不匹配：已改落值列表，UI 提示“类型不匹配” */
  mismatch?: boolean;
  /** + 不可用 */
  disabled?: boolean;
  reason?: string;
}

export interface AddProfile {
  families: ComponentFamily[];
  allowMacros: boolean;
  maxEffects?: number;
  effectCount?: number;
}

function blocked(reason: string): AddResolution {
  return { target: { kind: 'free' }, disabled: true, reason };
}

function acceptedMatches(def: ComponentDef, accepted: TypeId[]): boolean {
  if (accepted.length === 0) return false;
  return canFill(def, accepted);
}

/**
 * 规范 3.3：valueParam > 条件区/slot > 效果区/slot > free/valueList/null。
 * 值类别与 valueParam 类型不匹配时落值列表并标记 mismatch。
 */
export function resolveAddTarget(
  focus: EditorFocus,
  family: ComponentFamily,
  def: ComponentDef | undefined,
  accepted: TypeId[] = [],
  profile?: AddProfile,
): AddResolution {
  if (profile && !profile.families.includes(family)) {
    return blocked(`${family} 不在当前编辑器范围内`);
  }
  if (
    family === 'effect' &&
    profile?.maxEffects !== undefined &&
    (profile.effectCount ?? 0) >= profile.maxEffects
  ) {
    return blocked('当前宏只允许一个根效果');
  }

  if (focus?.kind === 'valueParam') {
    if (family !== 'value') return blocked('当前焦点是值参数，只能新建值');
    const fits = accepted.length > 0 && (!def || acceptedMatches(def, accepted));
    if (!fits) {
      return {
        target: { kind: 'values' },
        mismatch: true,
        reason: '类型不匹配，已加入值列表',
      };
    }
    return { target: { kind: 'param', nodeUid: focus.nodeUid, path: focus.paramPath } };
  }

  if (focus?.kind === 'conditionArea' || focus?.kind === 'conditionSlot') {
    if (family !== 'condition') return blocked('当前焦点是条件区，只能新建条件');
    if (focus.kind === 'conditionArea') return { target: { kind: 'conditionRoot' } };
    return { target: { kind: 'slot', nodeUid: focus.nodeUid, slot: focus.slot, slotKind: 'condition' } };
  }

  if (focus?.kind === 'effectArea' || focus?.kind === 'effectSlot') {
    if (family !== 'effect') return blocked('当前焦点是效果区，只能新建效果');
    if (focus.kind === 'effectArea') return { target: { kind: 'effect', index: focus.index } };
    return { target: { kind: 'slot', nodeUid: focus.nodeUid, slot: focus.slot, slotKind: 'effect' } };
  }

  // free / valueList / null
  if (family === 'value') return { target: { kind: 'values' } };
  return { target: { kind: 'free' } };
}

export function addTargetLabel(target: AddTarget): string {
  switch (target.kind) {
    case 'conditionRoot':
      return '条件区';
    case 'slot':
      return '槽位';
    case 'effect':
      return '效果区';
    case 'param':
      return '参数槽';
    case 'values':
      return '值列表';
    case 'free':
      return '游离区';
  }
}
