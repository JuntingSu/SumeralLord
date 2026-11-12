// 值 chip 摘要：游离值的短文本，不依赖地图上下文。
import type { ComponentNode, LiteralValue } from '@dl/shared';
import { getComponent, isMacroInstance } from '@dl/shared';

function literalText(value: LiteralValue | undefined): string {
  if (value === undefined || value === null) return '无';
  if (Array.isArray(value)) return value.map((item) => literalText(item)).join('、');
  if (typeof value === 'boolean') return value ? '是' : '否';
  if (typeof value === 'object') {
    const point = value as { q?: number; r?: number };
    if (Number.isInteger(point.q) && Number.isInteger(point.r)) return `(${point.q}, ${point.r})`;
    return '对象';
  }
  return String(value);
}

function paramLiteral(node: ComponentNode, key: string): LiteralValue | undefined {
  if (isMacroInstance(node)) return undefined;
  const value = node.params[key];
  return value?.kind === 'literal' ? value.value : undefined;
}

/** 值组件 chip 摘要：状态 / 前态 / 引用 / 列表 / 变量 / 条件列表。 */
export function valueSummary(node: ComponentNode): string {
  if (isMacroInstance(node)) return `宏 ${node.macroId}@${node.version}`;
  const label = getComponent('value', node.op)?.display.label ?? node.op;
  switch (node.op) {
    case 'state_value': {
      const path = paramLiteral(node, 'path');
      const at = paramLiteral(node, 'at');
      const text = typeof path === 'string' && path ? path : '状态';
      return at === 'before' ? `前态 ${text}` : `状态 ${text}`;
    }
    case 'ref_value': {
      const cid = paramLiteral(node, 'cid');
      return typeof cid === 'string' && cid ? `引用 ${cid}` : '引用值';
    }
    case 'list_value': {
      const items = paramLiteral(node, 'items');
      if (!Array.isArray(items) || items.length === 0) return '空列表';
      return `列表 ${items.map((item) => literalText(item)).join('、')}`;
    }
    case 'variable_value': {
      const varId = paramLiteral(node, 'var_id');
      return typeof varId === 'string' && varId ? `变量 ${varId}` : '变量值';
    }
    case 'condition_value':
      return '条件值';
    case 'current_player':
      return '当前玩家';
    case 'next_after_player':
      return '下一位玩家';
    default: {
      if (node.op.startsWith('as_')) {
        const source = paramLiteral(node, 'source');
        return `转为${label.replace(/^转为/, '')}${source === undefined ? '' : ` ${literalText(source)}`}`;
      }
      return label;
    }
  }
}
