// 触发器组件拖拽/嵌套规则（纯函数）。
export type DropTargetKind = 'cond' | 'eff' | 'free' | 'group' | 'ifThen' | 'ifElse';

export interface GroupInfo {
  op: string;
  uid: number;
  kind?: 'condition' | 'effect';
  children: Array<{ uid: number }>;
  elseChildren?: Array<{ uid: number }>;
}

export interface DropNode {
  uid: number;
  kind: 'condition' | 'effect';
}

export interface CanDropResult {
  ok: boolean;
  reason?: string;
}

export function canDropNode(
  target: DropTargetKind,
  node: DropNode,
  group?: GroupInfo | null,
  isAncestor?: (uid: number, node: GroupInfo) => boolean,
): CanDropResult {
  if (target === 'cond') {
    return node.kind === 'condition'
      ? { ok: true }
      : { ok: false, reason: '条件区只能放条件组件' };
  }
  if (target === 'eff') {
    return node.kind === 'effect'
      ? { ok: true }
      : { ok: false, reason: '效果区只能放效果组件' };
  }
  if (target === 'free') return { ok: true };
  if (target === 'ifThen' || target === 'ifElse') {
    if (!group) return { ok: false, reason: '目标分支不存在' };
    if (group.op !== 'if') return { ok: false, reason: '目标不是条件分支' };
    if (group.uid === node.uid) return { ok: false, reason: '不能放入自身' };
    if (group.kind && group.kind !== node.kind) {
      return {
        ok: false,
        reason: group.kind === 'condition' ? '条件分支只能放条件组件' : '效果分支只能放效果组件',
      };
    }
    return { ok: true };
  }
  if (target !== 'group') return { ok: false, reason: '未知放置区域' };
  if (node.kind !== 'condition') return { ok: false, reason: '条件组只能放条件组件' };
  if (!group) return { ok: false, reason: '目标条件组不存在' };
  if (group.uid === node.uid) return { ok: false, reason: '不能放入自身' };
  if (isAncestor?.(node.uid, group)) return { ok: false, reason: '不能放入自己的子节点' };
  if (group.op === 'not' && group.children.length > 0 && group.children[0].uid !== node.uid) {
    return { ok: false, reason: '「不满足」只能包含一个条件' };
  }
  return { ok: true };
}
