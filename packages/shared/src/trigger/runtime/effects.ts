// 效果执行（§7）：结构 if 由框架展开，叶子按参数组合逐次调用 handler。
import type { ComponentNode, ComponentNodeObject } from '../model.js';
import { getComponent } from '../spec/registry.js';
import { isMacroInstance } from '../serialize.js';
import type { TriggerEvalContext } from './context.js';
import { forEachCombination, resolveParams } from './resolve.js';

function slotChildren(node: ComponentNodeObject, name: string): ComponentNode[] {
  const value = node.slots?.[name];
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}

export function executeEffectNode(node: ComponentNode, ctx: TriggerEvalContext): void {
  if (isMacroInstance(node)) return;

  if (node.op === 'if') {
    const test = node.params.test;
    let pass = false;
    if (test?.kind === 'literal' && typeof test.value === 'boolean') {
      pass = test.value;
    } else if (test?.kind === 'value') {
      const result = ctx.services.evaluateValue(test.node, ctx, 'bool');
      pass = result.ok && result.value === true;
    }
    for (const child of slotChildren(node, pass ? 'then' : 'else')) {
      executeEffectNode(child, ctx);
    }
    return;
  }

  const def = getComponent('effect', node.op);
  if (!def || def.family !== 'effect') return;
  const resolved = resolveParams(def, node, ctx);
  forEachCombination(resolved, (params) => {
    def.execute(ctx.host, params);
  });
}

export function executeEffectList(effects: readonly ComponentNode[], ctx: TriggerEvalContext): void {
  for (const effect of effects) executeEffectNode(effect, ctx);
}
