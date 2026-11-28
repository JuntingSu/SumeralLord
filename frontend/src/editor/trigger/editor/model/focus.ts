// `+` 目标解析：唯一由显式 EditorFocus 决定，不读 DOM 焦点。
import type { ComponentDef, ComponentFamily, TypeId } from '@dl/shared';
import { canFill } from '../../registry/cascade';
import type { DropTarget } from './dnd';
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
  /** reason 只是说明，不是错误（提示不标红） */
  notice?: boolean;
}

export interface AddProfile {
  families: ComponentFamily[];
  allowMacros: boolean;
  maxEffects?: number;
  effectCount?: number;
  /** 条件区已经有一个条件：新增条件不再替换它，改落游离区 */
  hasCondition?: boolean;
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
    if (focus.kind === 'conditionArea') {
      // 条件区只能有一个条件：已经有条件时不静默替换，改放游离区。
      if (profile?.hasCondition) {
        return { target: { kind: 'free' }, reason: '条件区已有条件，新条件放入游离区', notice: true };
      }
      return { target: { kind: 'conditionRoot' } };
    }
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

/** 点选/拖到某个区域时写入的焦点；DropZone 用它判断自己是不是当前插入位。 */
export function focusForDropTarget(target: DropTarget): EditorFocus {
  switch (target.kind) {
    case 'conditionRoot':
      return { kind: 'conditionArea' };
    case 'conditionSlot':
      return { kind: 'conditionSlot', nodeUid: target.nodeUid, slot: target.slot };
    case 'effectGap':
      return { kind: 'effectArea', index: target.index };
    case 'effectSlot':
      return { kind: 'effectSlot', nodeUid: target.nodeUid, slot: target.slot };
    case 'valueParam':
      return { kind: 'valueParam', nodeUid: target.nodeUid, paramPath: target.path, accepted: target.accepted };
    case 'free':
      return { kind: 'free' };
    case 'valueList':
      return { kind: 'valueList' };
  }
}

/** 两个焦点是否指向同一处（用于插入位高亮）。 */
export function sameFocus(a: EditorFocus, b: EditorFocus): boolean {
  if (!a || !b || a.kind !== b.kind) return false;
  switch (a.kind) {
    case 'conditionSlot':
      return b.kind === 'conditionSlot' && a.nodeUid === b.nodeUid && a.slot === b.slot;
    case 'effectSlot':
      return b.kind === 'effectSlot' && a.nodeUid === b.nodeUid && a.slot === b.slot;
    case 'effectArea':
      return b.kind === 'effectArea' && a.index === b.index;
    case 'valueParam':
      return b.kind === 'valueParam' && a.nodeUid === b.nodeUid && a.paramPath === b.paramPath;
    default:
      return true;
  }
}
