// 加载期编译（§10.2）：结构规范化 + cid 表 + anchor；宏在进入运行前展开。
import type { ComponentNode, ComponentNodeObject, MacroDef, TriggerDefV4 } from '../model.js';
import { expandTriggerDef, findMissingMacros, macroIndex } from '../macro/expand.js';
import { isMacroInstance, normalizeComponentNode, normalizeTriggerDef } from '../serialize.js';
import { getComponent } from '../spec/registry.js';
import { collectTriggerCids, walkComponent } from '../validate/context.js';
import type { CompiledTrigger } from './context.js';

export interface CompileTriggerOptions {
  /** 地形实例本格；编译后供 self_tile 使用 */
  selfTile?: number;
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
  selfTileOrOptions: number | CompileTriggerOptions | undefined,
): CompileTriggerOptions {
  if (typeof selfTileOrOptions === 'number') return { selfTile: selfTileOrOptions };
  return selfTileOrOptions ?? {};
}

function prefixLiteralVar(node: ComponentNodeObject, key: string, prefix: string): void {
  const value = node.params[key];
  if (value?.kind !== 'literal' || typeof value.value !== 'string') return;
  if (value.value.startsWith(prefix)) return;
  value.value = `${prefix}${value.value}`;
}

/**
 * 地形规则按地块实例隔离变量：旧引擎用 terrain:slot:tile:varId，
 * v4 在编译到具体 anchor 时补同样的前缀，避免多个地形实例共享变量。
 */
function namespaceTerrainVars(trigger: TriggerDefV4): void {
  const terrain = trigger.terrain;
  if (!terrain) return;
  const prefix = `terrain:${terrain.slot}:${terrain.tile}:`;
  const visit = (node: ComponentNodeObject): void => {
    if (node.op === 'declare' || node.op === 'change' || node.op === 'variable_value') {
      prefixLiteralVar(node, 'var_id', prefix);
    }
    if (node.op === 'state_assert' || node.op === 'state_value') {
      const args = node.params.args;
      if (args?.kind === 'args') {
        const field = args.fields.var;
        if (field?.kind === 'literal' && typeof field.value === 'string' && !field.value.startsWith(prefix)) {
          field.value = `${prefix}${field.value}`;
        }
      }
    }
  };
  walkComponent(trigger.when, `${trigger.id}.when`, visit);
  trigger.effects.forEach((effect, index) => walkComponent(effect, `${trigger.id}.effects.${index}`, visit));
  for (const entry of trigger.components ?? []) {
    walkComponent(entry.node, `${trigger.id}.components.${entry.cid}`, visit);
  }
}

/** 单个触发器 → 运行期编译树；非法实例请先走 validate。 */
export function compileTrigger(
  trigger: TriggerDefV4,
  selfTileOrOptions?: number | CompileTriggerOptions,
): CompiledTrigger {
  const options = expandOptions(selfTileOrOptions);
  const macros = macroIndex(options.macros ?? []);
  const missing = findMissingMacros(trigger, macros);
  if (missing.length > 0) {
    throw new Error(`缺少宏：${missing.join('、')}（请先把宏定义导入地图）`);
  }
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
  let expanded = expandTriggerDef(trigger, macros, nextCid);
  if (expanded.terrain) {
    // 地形规则在多个地块实例间复用同一份定义，先深拷贝再补实例前缀，避免污染源规则。
    expanded = normalizeTriggerDef(expanded);
    namespaceTerrainVars(expanded);
  }
  const table = collectTriggerCids(expanded);
  const cidTable = new Map<string, ComponentNode>();
  for (const entry of table.entries.values()) cidTable.set(entry.cid, entry.node);

  return {
    source: expanded,
    when: normalizeChild(expanded.when, 'condition'),
    effects: expanded.effects.map((effect) => normalizeChild(effect, 'effect')),
    cidTable,
    selfTile: options.selfTile ?? expanded.terrain?.tile,
    priority: expanded.priority ?? 0,
    once: expanded.once === true,
    repeatable: expanded.repeatable === true,
    delay: expanded.delay,
    terrain: expanded.terrain,
  };
}

export function compileTriggerList(
  triggers: readonly TriggerDefV4[],
  selfTileOrOptions?: number | CompileTriggerOptions,
): CompiledTrigger[] {
  return triggers.map((trigger) => compileTrigger(trigger, selfTileOrOptions));
}
