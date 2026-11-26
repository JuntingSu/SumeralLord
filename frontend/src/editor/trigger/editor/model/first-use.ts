// 展示期"首次出现"：同一个 id 在命名空间里由第一处声明，其余都是引用。
// 地图宿主用 textIdsBefore 接入"排在前面的其它触发器"；宏/地形文档本身就是完整命名空间。
import type { ComponentNode, TriggerDefV4 } from '@dl/shared';
import { walkComponent } from '@dl/shared';
import { isSlotEntry, type EditorDoc, type EditorNode } from './types';
import { isSlotRef } from './nodes';

/** 文档遍历顺序：条件 → 效果 → 游离组件；先父后子，槽位子节点就地展开。 */
export function walkDocNodes(doc: EditorDoc, visit: (node: EditorNode) => void): void {
  const walk = (node: EditorNode): void => {
    visit(node);
    for (const slot of Object.values(node.slots ?? {})) {
      if (!slot || isSlotRef(slot)) continue;
      for (const child of Array.isArray(slot) ? slot : [slot]) walk(child);
    }
  };
  if (doc.condition) walk(doc.condition);
  for (const effect of doc.effects) if (!isSlotEntry(effect)) walk(effect);
  for (const node of doc.free) walk(node);
}

function literalOf(node: EditorNode, key: string): string | undefined {
  const value = node.params[key];
  if (value?.kind !== 'literal') return undefined;
  if (typeof value.value === 'string') return value.value === '' ? undefined : value.value;
  if (typeof value.value === 'number') return String(value.value);
  return undefined;
}

/** doc 每次 dispatch 都是新对象，按对象身份缓存即可。 */
const CACHE = new WeakMap<EditorDoc, Map<string, Map<string, string>>>();

/** paramKey 的字面量值 → 首次出现它的节点 uid。 */
export function firstLiteralOwners(doc: EditorDoc, paramKey: string): Map<string, string> {
  let byKey = CACHE.get(doc);
  if (!byKey) {
    byKey = new Map();
    CACHE.set(doc, byKey);
  }
  const cached = byKey.get(paramKey);
  if (cached) return cached;
  const owners = new Map<string, string>();
  walkDocNodes(doc, (node) => {
    const value = literalOf(node, paramKey);
    if (value === undefined || owners.has(value)) return;
    owners.set(value, node.uid);
  });
  byKey.set(paramKey, owners);
  return owners;
}

/** 当前节点的 paramKey 是否在命名空间首次出现该值。 */
export function isFirstLiteralUse(
  doc: EditorDoc,
  node: EditorNode,
  paramKey: string,
  before?: ReadonlySet<string>,
): boolean {
  const value = literalOf(node, paramKey);
  // 还没填 id / 非字面量：不可能是"引用已有"，按定义展示（否则内容参数无从填写）。
  if (value === undefined) return true;
  // 命名空间里排在本文档之前的组件已经声明过 → 这里是引用。
  if (before?.has(value)) return false;
  return firstLiteralOwners(doc, paramKey).get(value) === node.uid;
}

/** 一个序列化触发器里声明的文本 id（when → effects，含槽位子节点）。 */
export function collectTriggerTextIds(
  trigger: TriggerDefV4,
  into = new Set<string>(),
): Set<string> {
  const visit = (node: ComponentNode): void => {
    if (!('op' in node)) return;
    if (node.op !== 'show_text' && node.op !== 'show_choice_text') return;
    const value = node.params.text_id;
    if (value?.kind === 'literal' && typeof value.value === 'string' && value.value !== '') {
      into.add(value.value);
    }
  };
  walkComponent(trigger.when, '', visit);
  for (const effect of trigger.effects) walkComponent(effect, '', visit);
  return into;
}
