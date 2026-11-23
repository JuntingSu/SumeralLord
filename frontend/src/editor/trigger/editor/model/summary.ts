// 组件/参数摘要：卡片 display 预览与值 chip 文本。
import type { ParamDef } from '@dl/shared';
import { formatDisplay, formatLiteral } from '../../registry/display';
import { getParamAt, isMacroNode, isSlotRef, nodeDef, resolveValueNode } from './nodes';
import { literalTypeFor } from './param-types';
import type { EditorDoc, EditorNode } from './types';

function paramOf(node: EditorNode, param: ParamDef) {
  return param.patch ? getParamAt(node, `patch.${param.key}`) : getParamAt(node, param.key);
}

export function paramSummary(
  doc: EditorDoc,
  node: EditorNode,
  param: ParamDef,
  depth = 0,
): string {
  const value = paramOf(node, param);
  if (!value) return '—';
  if (value.kind === 'modifier') return value.modifier === 'unchanged' ? '不修改' : '取反';
  if (value.kind === 'value') {
    return nodeSummary(doc, resolveValueNode(doc, value.node), depth + 1);
  }
  if (value.kind === 'literal') {
    if (Array.isArray(value.value)) {
      const element = value.type ? /^List<(.*)>$/.exec(value.type)?.[1] : undefined;
      return value.value.map((item) => formatLiteral(element, item)).join('、');
    }
    return formatLiteral(value.type ?? literalTypeFor(param, value), value.value);
  }
  if (value.kind === 'hole') return `参数 ${value.name}`;
  if (value.kind === 'slotRef') return `槽位 ${value.name}`;
  return Object.entries(value.fields)
    .map(([key, inner]) =>
      inner.kind === 'literal' ? `${key}=${formatLiteral(undefined, inner.value)}` : `${key}=…`,
    )
    .join('，');
}

export function nodeTitle(node: EditorNode): string {
  if (isMacroNode(node)) return `宏 ${node.macroId}@${node.version}`;
  return nodeDef(node)?.display.label ?? node.op;
}

export function nodeSummary(doc: EditorDoc, node: EditorNode, depth = 0): string {
  if (isMacroNode(node)) return nodeTitle(node);
  const def = nodeDef(node);
  if (!def || depth > 6) return node.op;
  const details = def.params
    .filter((param) => !param.dynamicGroup)
    .map((param) => `${param.label ?? param.key} ${paramSummary(doc, node, param, depth)}`)
    .join('，');
  return details ? `${def.display.label}（${details}）` : def.display.label;
}

/** 卡片 display 模板；slot 段显示子组件标题。 */
export function displayText(doc: EditorDoc, node: EditorNode): string {
  if (isMacroNode(node)) return nodeTitle(node);
  const def = nodeDef(node);
  if (!def) return node.op;
  return formatDisplay(def.display, {    param: (key: string) => {
      const param = def.params.find((entry) => entry.key === key);
      return param ? paramSummary(doc, node, param) : key;
    },
    list: (key: string) => {
      const param = def.params.find((entry) => entry.key === key);
      return param ? paramSummary(doc, node, param) : '';
    },
    patch: (_keys?: string[], fallback?: string) => {
      const fields = Object.entries(node.params.patch?.kind === 'patch' ? node.params.patch.fields : {})
        .filter(([, value]) => !(value.kind === 'modifier' && value.modifier === 'unchanged'))
        .map(([key, value]) => `${key}=${value.kind === 'literal' ? formatLiteral(undefined, value.value) : '…'}`);
      return fields.length > 0 ? fields.join('、') : `${fallback ?? ''} 不修改`.trim();
    },
    slot: (name: string) => {
      const slot = node.slots?.[name];
      if (!slot || isSlotRef(slot)) return '';
      return (Array.isArray(slot) ? slot : [slot]).map((child) => nodeTitle(child)).join('、');
    },
  });
}
