// 值组件执行（§5）：状态值、引用、条件值、列表值与通用 handler 求值。
import type {
  ComponentNode,
  ComponentNodeObject,
  LiteralValue,
  ResolvedParams,
  TypeId,
  ValueContext,
  ValueDef,
  ValueResult,
} from '../model.js';
import { isMacroInstance } from '../serialize.js';
import { getComponent } from '../spec/registry.js';
import { resolveStatePath } from '../state-paths.js';
import { parseGenericTypeId } from '../types/catalog.js';
import type { TriggerEvalContext } from './context.js';
import { forEachCombination, resolveParams, resolvePath, scalarOf } from './resolve.js';

function valueContext(ctx: TriggerEvalContext): ValueContext {
  return {
    state: ctx.state,
    beforeState: ctx.beforeState,
    typeEnv: { types: {}, cidTypes: {} },
    selfTile: ctx.selfTile,
    resolveCid: (cid) => evaluateRefByCid(cid, ctx),
    triggerIds: ctx.triggerIds,
    terrainCatalog: ctx.terrain,
  };
}

function evaluateStateValue(node: ComponentNodeObject, ctx: TriggerEvalContext): ValueResult {
  const resolved = resolvePath(node, ctx);
  if (!resolved) return { ok: false };
  const value = resolveStatePath(resolved.state, resolved.path);
  return value === undefined ? { ok: false } : { ok: true, value: value as LiteralValue };
}

export function evaluateRefByCid(
  cid: string,
  ctx: TriggerEvalContext,
  expected?: TypeId,
): ValueResult {
  const frozen = ctx.frozen?.get(cid);
  if (frozen) return frozen;
  const cached = ctx.valueCache.get(cid);
  if (cached) return cached;
  if (ctx.refStack.has(cid)) return { ok: false };

  const target = ctx.cidTable.get(cid);
  if (!target || isMacroInstance(target)) return { ok: false };

  ctx.refStack.add(cid);
  let result: ValueResult;
  const valueDef = getComponent('value', target.op);
  if (valueDef) {
    result = evaluateValueNode(target, ctx, expected);
  } else if (getComponent('condition', target.op)) {
    const condition = ctx.services.evaluateCondition(target, ctx);
    if (expected && parseGenericTypeId(expected)?.kind === 'List') {
      result = condition.list ? { ok: true, value: condition.list.values } : { ok: false };
    } else {
      result = { ok: true, value: condition.bool };
    }
  } else {
    result = { ok: false };
  }
  ctx.refStack.delete(cid);
  ctx.valueCache.set(cid, result);
  return result;
}

function evaluateRefValue(
  node: ComponentNodeObject,
  ctx: TriggerEvalContext,
  expected?: TypeId,
): ValueResult {
  const cid = node.params.cid;
  if (cid?.kind !== 'literal' || typeof cid.value !== 'string') return { ok: false };
  return evaluateRefByCid(cid.value, ctx, expected);
}

function evaluateConditionValue(
  node: ComponentNodeObject,
  ctx: TriggerEvalContext,
  expected?: TypeId,
): ValueResult {
  const slot = node.slots?.condition;
  const conditionNode = Array.isArray(slot) ? slot[0] : slot;
  if (!conditionNode) return { ok: false };
  const result = ctx.services.evaluateCondition(conditionNode, ctx);
  if (expected && parseGenericTypeId(expected)?.kind === 'List') {
    return result.list ? { ok: true, value: result.list.values } : { ok: false };
  }
  return { ok: true, value: result.bool };
}

function evaluateListValue(node: ComponentNodeObject, ctx: TriggerEvalContext): ValueResult {
  const items = node.params.items;
  if (!items) return { ok: true, value: [] };
  if (items.kind === 'literal') {
    if (Array.isArray(items.value)) return { ok: true, value: items.value };
    return { ok: true, value: [items.value] };
  }
  if (items.kind === 'value') {
    const result = ctx.services.evaluateValue(items.node, ctx);
    if (!result.ok) return { ok: true, value: [] };
    return { ok: true, value: Array.isArray(result.value) ? result.value : [result.value] };
  }
  return { ok: true, value: [] };
}

function evaluateByHandler(
  def: ValueDef,
  node: ComponentNodeObject,
  ctx: TriggerEvalContext,
): ValueResult {
  const resolved = resolveParams(def, node, ctx);
  const valueCtx = valueContext(ctx);
  const values: LiteralValue[] = [];
  let combinations = 0;

  forEachCombination(resolved, (params) => {
    combinations += 1;
    const result = def.resolve(valueCtx, params);
    if (result.ok) values.push(result.value);
  });

  if (combinations === 0) {
    return def.provides.value.kind === 'listOf' ? { ok: true, value: [] } : { ok: false };
  }
  if (combinations === 1) {
    return values.length === 1 ? { ok: true, value: values[0] } : { ok: false };
  }
  // list 升格：失败元素丢弃；全部失败视为空 list
  return { ok: true, value: values };
}

/** 值组件入口；宏实例在 P6 展开前返回无值。 */
export function evaluateValueNode(
  node: ComponentNode,
  ctx: TriggerEvalContext,
  expected?: TypeId,
): ValueResult {
  if (isMacroInstance(node)) return { ok: false };

  switch (node.op) {
    case 'state_value':
      return evaluateStateValue(node, ctx);
    case 'ref_value':
      return evaluateRefValue(node, ctx, expected);
    case 'condition_value':
      return evaluateConditionValue(node, ctx, expected);
    case 'list_value':
      return evaluateListValue(node, ctx);
    default: {
      const def = getComponent('value', node.op);
      if (!def || def.family !== 'value') return { ok: false };
      return evaluateByHandler(def, node, ctx);
    }
  }
}

/** 供 handler / 测试读取标量参数。 */
export function literalParam(params: ResolvedParams, key: string): LiteralValue | undefined {
  return scalarOf(params, key);
}
