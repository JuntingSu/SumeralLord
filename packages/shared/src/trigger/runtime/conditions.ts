// 条件执行（§6）：结构双投影、叶子 scalar/consumer/producer、state_assert。
import type {
  ComponentNode,
  ComponentNodeObject,
  ConditionContext,
  ConditionDef,
  LiteralValue,
  ResolvedParams,
  TypeId,
} from '../model.js';
import { anyElementOf, findParam, isAnyLiteral } from '../params.js';
import { getComponent } from '../spec/registry.js';
import { isMacroInstance } from '../serialize.js';
import { resolveStatePath, stateArgTypeId } from '../state-paths.js';
import { parseGenericTypeId } from '../types/catalog.js';
import { paramSelectedType } from '../types/param-type.js';
import type { ConditionResult, TriggerEvalContext } from './context.js';
import { anyDomainNonEmpty, typeDomainValues } from './quantify.js';
import type { ParamRequirement } from './resolve.js';
import { forEachCombination, resolveParams, resolvePath, scalarOf } from './resolve.js';

const ARG_KEYS = ['seat', 'tile', 'trigger', 'text', 'var'] as const;
type ArgKey = (typeof ARG_KEYS)[number];

function isArgKey(key: string): key is ArgKey {
  return (ARG_KEYS as readonly string[]).includes(key);
}

function slotChildren(node: ComponentNodeObject, name: string): ComponentNode[] {
  const value = node.slots?.[name];
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}

function valueKey(value: LiteralValue): string {
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

const NUMERIC_TYPES = new Set(['int', 'tile', 'seat', 'owner', 'team', 'flag', 'terrain', 'difficulty', 'position']);

/** 列表投影的确定性排序与去重。 */
export function canonicalizeValues(
  type: TypeId,
  values: readonly LiteralValue[],
  ctx: TriggerEvalContext,
): LiteralValue[] {
  const unique = new Map<string, LiteralValue>();
  for (const value of values) unique.set(valueKey(value), value);
  const result = [...unique.values()];
  if (NUMERIC_TYPES.has(type)) {
    return result.sort((a, b) => Number(a) - Number(b));
  }
  if (type === 'triggerId') {
    const order = new Map(ctx.triggerIds.map((id, index) => [id, index]));
    return result.sort((a, b) => (order.get(String(a)) ?? 0) - (order.get(String(b)) ?? 0));
  }
  if (type === 'bool') {
    return result.sort((a, b) => (a === b ? 0 : a ? 1 : -1));
  }
  return result.sort((a, b) => {
    const left = String(a);
    const right = String(b);
    return left < right ? -1 : left > right ? 1 : 0;
  });
}

function conditionCtx(ctx: TriggerEvalContext, mode: 'producer' | 'consumer'): ConditionContext {
  return {
    state: ctx.state,
    beforeState: ctx.beforeState,
    delta: ctx.delta,
    transition: ctx.transition,
    mode,
    anchor: ctx.anchor,
    fired: ctx.fired,
  };
}

function listElementType(def: ConditionDef, key: string): TypeId | undefined {
  const param = findParam(def, key);
  if (!param) return undefined;
  const selected = paramSelectedType(param);
  if (!selected) return undefined;
  const parsed = parseGenericTypeId(selected);
  if (parsed?.kind === 'Any' || parsed?.kind === 'List') return parsed.element;
  return selected;
}

/**
 * 在给定 listFrom 候选值下求值一次叶子：
 * - 其他 list 参数按 ∃ 展开；
 * - Any 参数保持通配（handler 用 isAny 跳过约束），域为空则 false。
 */
function leafHolds(
  def: ConditionDef,
  resolved: ReturnType<typeof resolveParams>,
  overrideKey: string | undefined,
  overrideValue: LiteralValue | undefined,
  ctx: TriggerEvalContext,
  mode: 'producer' | 'consumer',
): boolean {
  const axes: Array<{ key: string; options: ParamRequirement[] }> = [];
  for (const param of def.params) {
    const key = param.key;
    const requirement: ParamRequirement | undefined =
      overrideKey === key && overrideValue !== undefined
        ? { kind: 'scalar', value: overrideValue }
        : resolved.params[key];
    if (!requirement) continue;
    if (requirement.kind === 'none') return false;
    if (requirement.kind === 'any') {
      if (!anyDomainNonEmpty(requirement.type, ctx)) return false;
      axes.push({ key, options: [requirement] });
      continue;
    }
    if (requirement.kind === 'list') {
      if (requirement.values.length === 0) return false;
      axes.push({
        key,
        options: requirement.values.map((value) => ({ kind: 'scalar', value })),
      });
      continue;
    }
    axes.push({ key, options: [requirement] });
  }

  let found = false;
  const cursor = axes.map(() => 0);
  const emit = () => {
    const params: ResolvedParams = {};
    axes.forEach((axis, index) => {
      const requirement = axis.options[cursor[index]];
      params[axis.key] = toResolvedParam(requirement);
    });
    if (def.evaluate(conditionCtx(ctx, mode), params)) found = true;
  };
  const walk = (index: number) => {
    if (found) return;
    if (index === axes.length) {
      emit();
      return;
    }
    for (let i = 0; i < axes[index].options.length; i += 1) {
      cursor[index] = i;
      walk(index + 1);
      if (found) return;
    }
  };
  walk(0);
  return found;
}

function toResolvedParam(requirement: ParamRequirement): ResolvedParams[string] {
  switch (requirement.kind) {
    case 'scalar':
      return { kind: 'value', value: requirement.value, type: requirement.type };
    case 'modifier':
      return { kind: 'modifier', modifier: requirement.modifier };
    case 'list':
      return { kind: 'list', values: requirement.values };
    case 'any':
      return { kind: 'any', type: requirement.type };
    case 'none':
      throw new Error('none 不能进入条件参数');
  }
}

function evaluateLeaf(
  def: ConditionDef,
  node: ComponentNodeObject,
  ctx: TriggerEvalContext,
  mode: 'producer' | 'consumer',
): ConditionResult {
  const resolved = resolveParams(def, node, ctx);
  const listFrom = def.listFrom;
  if (!listFrom) {
    return { bool: leafHolds(def, resolved, undefined, undefined, ctx, mode) };
  }

  const key = typeof listFrom === 'string' ? listFrom : listFrom.arg;
  const requirement = resolved.params[key];
  const elementType = listElementType(def, key);
  if (!requirement || requirement.kind === 'none' || !elementType) return { bool: false };

  if (requirement.kind === 'any') {
    const domain = typeDomainValues(elementType, ctx);
    const passing: LiteralValue[] = [];
    for (const candidate of domain) {
      if (leafHolds(def, resolved, key, candidate, ctx, 'producer')) passing.push(candidate);
    }
    const values = canonicalizeValues(elementType, passing, ctx);
    return { bool: values.length > 0, list: { type: elementType, values } };
  }

  if (requirement.kind === 'list') {
    if (requirement.values.length === 0) return { bool: false };
    // 消费模式：∀x ∈ L, ∃其他参数组合
    const bool = requirement.values.every((value) =>
      leafHolds(def, resolved, key, value, ctx, 'consumer'),
    );
    return { bool };
  }

  if (requirement.kind === 'scalar') {
    const bool = leafHolds(def, resolved, key, requirement.value, ctx, 'consumer');
    return {
      bool,
      list: bool ? { type: elementType, values: [requirement.value] } : undefined,
    };
  }

  return { bool: false };
}

function leafRequiresContext(node: ComponentNodeObject): 'delta' | 'transition' | 'fired' | null {
  switch (node.op) {
    case 'tile_owner_changed':
    case 'force_gone':
    case 'soldier_enter':
    case 'soldier_leave':
      return 'delta';
    case 'phase_start':
    case 'phase_end':
    case 'turn_start':
      return 'transition';
    case 'trigger_fired':
      return 'fired';
    case 'state_assert': {
      const cmp = node.params.cmp;
      return cmp?.kind === 'literal' && cmp.value === 'changed' ? 'delta' : null;
    }
    default:
      return null;
  }
}

/** not 的上下文覆盖判定：缺少事件上下文时不能把“无法求值”当成 false 再取反。 */
export function conditionContextCovers(node: ComponentNode, ctx: TriggerEvalContext): boolean {
  if (isMacroInstance(node)) return true;
  const required = leafRequiresContext(node);
  if (required === 'delta' && !ctx.delta) return false;
  if (required === 'transition' && !ctx.transition) return false;
  if (required === 'fired' && !ctx.fired) return false;

  if (node.op === 'and' || node.op === 'or') {
    return slotChildren(node, 'items').every((child) => conditionContextCovers(child, ctx));
  }
  if (node.op === 'not') {
    const child = slotChildren(node, 'item')[0];
    return child ? conditionContextCovers(child, ctx) : false;
  }
  if (node.op === 'if') {
    return [...slotChildren(node, 'then'), ...slotChildren(node, 'else')].every((child) =>
      conditionContextCovers(child, ctx),
    );
  }
  return true;
}

function sameValue(a: unknown, b: unknown): boolean {
  if (typeof a === 'object' || typeof b === 'object') {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return Object.is(a, b);
}

export function compareStateValues(actual: unknown, expected: unknown, cmp: string): boolean {
  if (cmp === '=') return sameValue(actual, expected);
  if (cmp === '!=') return !sameValue(actual, expected);
  if (typeof actual !== 'number' || typeof expected !== 'number') return false;
  switch (cmp) {
    case '>':
      return actual > expected;
    case '<':
      return actual < expected;
    case '>=':
      return actual >= expected;
    case '<=':
      return actual <= expected;
    default:
      return false;
  }
}

function evaluateStateAssertAt(node: ComponentNodeObject, ctx: TriggerEvalContext): boolean {
  const resolved = resolvePath(node, ctx);
  if (!resolved) return false;

  const cmpParam = node.params.cmp;
  const cmp = cmpParam?.kind === 'literal' && typeof cmpParam.value === 'string' ? cmpParam.value : '=';

  if (cmp === 'changed') {
    const before = resolveStatePath(ctx.beforeState, resolved.path);
    const after = resolveStatePath(ctx.state, resolved.path);
    return before !== undefined && after !== undefined && !sameValue(before, after);
  }

  const actual = resolveStatePath(ctx.state, resolved.path);
  if (actual === undefined) return false;

  const expectedParam = node.params.value;
  let expected: LiteralValue | undefined;
  if (expectedParam?.kind === 'literal') {
    expected = expectedParam.value;
  } else if (expectedParam?.kind === 'value') {
    const result = ctx.services.evaluateValue(expectedParam.node, ctx);
    if (!result.ok) return false;
    expected = result.value;
  } else {
    return false;
  }

  return compareStateValues(actual, expected, cmp);
}

function evaluateStateAssertWithArg(
  node: ComponentNodeObject,
  ctx: TriggerEvalContext,
  key: string,
  value: LiteralValue,
): boolean {
  const args = node.params.args;
  if (args?.kind !== 'args') return false;
  const clone: ComponentNodeObject = {
    ...node,
    params: {
      ...node.params,
      args: { kind: 'args', fields: { ...args.fields, [key]: { kind: 'literal', value } } },
    },
  };
  return evaluateStateAssertAt(clone, ctx);
}

function evaluateStateAssert(
  node: ComponentNodeObject,
  ctx: TriggerEvalContext,
): ConditionResult {
  const listFromArg = node.listFromArg;
  if (!listFromArg) return { bool: evaluateStateAssertAt(node, ctx) };

  const args = node.params.args;
  const field = args?.kind === 'args' ? args.fields[listFromArg] : undefined;
  if (!field) return { bool: false };

  if (isAnyLiteral(field)) {
    const type = anyElementOf(field);
    if (!type) return { bool: false };
    const domain = typeDomainValues(type, ctx);
    const passing: LiteralValue[] = [];
    for (const candidate of domain) {
      if (evaluateStateAssertWithArg(node, ctx, listFromArg, candidate)) passing.push(candidate);
    }
    const values = canonicalizeValues(type, passing, ctx);
    return { bool: values.length > 0, list: { type, values } };
  }

  if (field.kind === 'literal' && Array.isArray(field.value)) {
    if (field.value.length === 0) return { bool: false };
    return {
      bool: field.value.every((value) => evaluateStateAssertWithArg(node, ctx, listFromArg, value)),
    };
  }

  if (field.kind === 'literal' && isArgKey(listFromArg)) {
    const type = stateArgTypeId(listFromArg);
    const bool = evaluateStateAssertWithArg(node, ctx, listFromArg, field.value);
    return { bool, list: bool ? { type, values: [field.value] } : undefined };
  }

  return { bool: false };
}

export function evaluateConditionNode(
  node: ComponentNode,
  ctx: TriggerEvalContext,
  mode: 'producer' | 'consumer' = ctx.mode,
): ConditionResult {
  if (isMacroInstance(node)) return { bool: false };

  switch (node.op) {
    case 'and': {
      const results = slotChildren(node, 'items').map((child) =>
        evaluateConditionNode(child, ctx, mode),
      );
      const bool = results.every((result) => result.bool);
      const lists = results.flatMap((result) => (result.list ? [result.list] : []));
      if (lists.length === 0) return { bool };
      const type = lists[0].type;
      if (lists.some((list) => list.type !== type)) return { bool };
      let values = lists[0].values;
      for (const list of lists.slice(1)) {
        const allowed = new Set(list.values.map(valueKey));
        values = values.filter((value) => allowed.has(valueKey(value)));
      }
      return { bool, list: { type, values: canonicalizeValues(type, values, ctx) } };
    }
    case 'or': {
      const results = slotChildren(node, 'items').map((child) =>
        evaluateConditionNode(child, ctx, mode),
      );
      const bool = results.some((result) => result.bool);
      const lists = results.flatMap((result) => (result.list ? [result.list] : []));
      if (lists.length === 0) return { bool };
      const type = lists[0].type;
      if (lists.some((list) => list.type !== type)) return { bool };
      const values = lists.flatMap((list) => list.values);
      return { bool, list: { type, values: canonicalizeValues(type, values, ctx) } };
    }
    case 'not': {
      const child = slotChildren(node, 'item')[0];
      if (!child) return { bool: false };
      if (!conditionContextCovers(child, ctx)) return { bool: false };
      return { bool: !evaluateConditionNode(child, ctx, mode).bool };
    }
    case 'if': {
      const test = node.params.test;
      let pass = false;
      if (test?.kind === 'literal' && typeof test.value === 'boolean') {
        pass = test.value;
      } else if (test?.kind === 'value') {
        const result = ctx.services.evaluateValue(test.node, ctx, 'bool');
        pass = result.ok && result.value === true;
      }
      const branch = slotChildren(node, pass ? 'then' : 'else')[0];
      return branch ? evaluateConditionNode(branch, ctx, mode) : { bool: false };
    }
    case 'state_assert':
      return evaluateStateAssert(node, ctx);
    default: {
      const def = getComponent('condition', node.op);
      if (!def || def.family !== 'condition') return { bool: false };
      return evaluateLeaf(def, node, ctx, mode);
    }
  }
}

/** 供测试 / 调试读取标量参数。 */
export function conditionScalar(params: ResolvedParams, key: string): LiteralValue | undefined {
  return scalarOf(params, key);
}
