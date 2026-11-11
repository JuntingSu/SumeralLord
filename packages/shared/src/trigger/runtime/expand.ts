// 加载期编译（§10.2）：结构规范化 + cid 表 + anchor；宏留到 P6 展开。
import type { ComponentNode, ComponentNodeObject, TriggerDefV4 } from '../model.js';
import { isMacroInstance, normalizeComponentNode } from '../serialize.js';
import { getComponent } from '../spec/registry.js';
import { collectTriggerCids } from '../validate/context.js';
import type { CompiledTrigger } from './context.js';

function normalizeChild(node: ComponentNode, family: 'condition' | 'effect'): ComponentNodeObject {
  if (isMacroInstance(node)) {
    throw new Error('P3 尚未支持宏实例展开（P6）');
  }
  const def = getComponent(family, node.op);
  if (!def) throw new Error(`未知 ${family} 组件 ${node.op}`);
  return normalizeComponentNode(node, def);
}

/** 单个触发器 → 运行期编译树；非法实例请先走 validate。 */
export function compileTrigger(trigger: TriggerDefV4, anchor?: number): CompiledTrigger {
  const table = collectTriggerCids(trigger);
  const cidTable = new Map<string, ComponentNode>();
  for (const entry of table.entries.values()) cidTable.set(entry.cid, entry.node);

  return {
    source: trigger,
    when: normalizeChild(trigger.when, 'condition'),
    effects: trigger.effects.map((effect) => normalizeChild(effect, 'effect')),
    cidTable,
    anchor: anchor ?? trigger.terrain?.tile,
    priority: trigger.priority ?? 0,
    once: trigger.once === true,
    repeatable: trigger.repeatable === true,
    delay: trigger.delay,
    terrain: trigger.terrain,
  };
}

export function compileTriggerList(triggers: readonly TriggerDefV4[], anchor?: number): CompiledTrigger[] {
  return triggers.map((trigger) => compileTrigger(trigger, anchor));
}
