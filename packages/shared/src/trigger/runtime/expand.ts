// 加载期编译（§10.2）：结构规范化 + cid 表 + anchor；宏在进入运行前展开。
import type { ComponentNode, ComponentNodeObject, MacroDef, TriggerDefV4 } from '../model.js';
import { expandTriggerDef, macroIndex } from '../macro/expand.js';
import { isMacroInstance, normalizeComponentNode } from '../serialize.js';
import { getComponent } from '../spec/registry.js';
import { collectTriggerCids } from '../validate/context.js';
import type { CompiledTrigger } from './context.js';

export interface CompileTriggerOptions {
  anchor?: number;
  macros?: readonly MacroDef[];
  nextCid?: () => string;
}

function normalizeChild(node: ComponentNode, family: 'condition' | 'effect'): ComponentNodeObject {
  if (isMacroInstance(node)) {
    throw new Error('宏实例应在编译期展开');
  }
  const def = getComponent(family, node.op);
  if (!def) throw new Error(`未知 ${family} 组件 ${node.op}`);
  return normalizeComponentNode(node, def);
}

function expandOptions(
  anchorOrOptions: number | CompileTriggerOptions | undefined,
): CompileTriggerOptions {
  if (typeof anchorOrOptions === 'number') return { anchor: anchorOrOptions };
  return anchorOrOptions ?? {};
}

/** 单个触发器 → 运行期编译树；非法实例请先走 validate。 */
export function compileTrigger(
  trigger: TriggerDefV4,
  anchorOrOptions?: number | CompileTriggerOptions,
): CompiledTrigger {
  const options = expandOptions(anchorOrOptions);
  const macros = macroIndex(options.macros ?? []);
  const usedCids = new Set<string>();
  for (const entry of collectTriggerCids(trigger).entries.values()) usedCids.add(entry.cid);
  let seq = 1;
  const nextCid =
    options.nextCid ??
    (() => {
      let cid = '';
      do {
        cid = `m${seq++}`;
      } while (usedCids.has(cid));
      usedCids.add(cid);
      return cid;
    });
  const expanded = expandTriggerDef(trigger, macros, nextCid);
  const table = collectTriggerCids(expanded);
  const cidTable = new Map<string, ComponentNode>();
  for (const entry of table.entries.values()) cidTable.set(entry.cid, entry.node);

  return {
    source: expanded,
    when: normalizeChild(expanded.when, 'condition'),
    effects: expanded.effects.map((effect) => normalizeChild(effect, 'effect')),
    cidTable,
    anchor: options.anchor ?? expanded.terrain?.tile,
    priority: expanded.priority ?? 0,
    once: expanded.once === true,
    repeatable: expanded.repeatable === true,
    delay: expanded.delay,
    terrain: expanded.terrain,
  };
}

export function compileTriggerList(
  triggers: readonly TriggerDefV4[],
  anchorOrOptions?: number | CompileTriggerOptions,
): CompiledTrigger[] {
  return triggers.map((trigger) => compileTrigger(trigger, anchorOrOptions));
}
