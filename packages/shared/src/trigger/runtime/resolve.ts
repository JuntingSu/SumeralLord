// 参数解析与组合（§4.4）：字面量 / 值组件 / 修饰符 / list 升格。
import type {
  ComponentDef,
  ComponentNodeObject,
  LiteralValue,
  ParamDef,
  ParamModifier,
  ParamValue,
  ResolvedParam,
  ResolvedParams,
  TypeId,
} from '../model.js';
import {
  findParam,
  flattenParamValues,
  inferredValueType,
  inferValueTypeFromShape,
  isAnyValue,
  isParamActive,
} from '../params.js';
import { parseParamRelation, type ParamRelationNode } from '../param-relation.js';
import { fillStatePath } from '../state-paths.js';
import { parseGenericTypeId } from '../types/catalog.js';
import { elementTypeOrSelf } from '../types/expr.js';
import { isAssignable } from '../types/order.js';
import { paramSelectedType } from '../types/param-type.js';
import type { TriggerEvalContext } from './context.js';

export type ParamRequirement =
  | { kind: 'scalar'; value: LiteralValue; type?: TypeId }
  | { kind: 'modifier'; modifier: ParamModifier }
  /** type 为值的声明类型（List<E> / List<List<E>>，含标签或按声明+层数推断）。 */
  | { kind: 'list'; values: LiteralValue[]; type?: TypeId }
  | { kind: 'any'; type: TypeId }
  | { kind: 'none' };

export interface ResolvedComponent {
  def: ComponentDef;
  node: ComponentNodeObject;
  params: Record<string, ParamRequirement>;
}

function resolveParamValue(
  value: ParamValue,
  param: ParamDef,
  ctx: TriggerEvalContext,
): ParamRequirement {
  if (value.kind === 'modifier') return { kind: 'modifier', modifier: value.modifier };
  if (value.kind === 'literal') {
    if (Array.isArray(value.value)) {
      return { kind: 'list', values: value.value, type: inferredValueType(value, param) };
    }
    return {
      kind: 'scalar',
      value: value.value,
      type: value.type ?? paramSelectedType(param),
    };
  }
  if (value.kind === 'value') {
    if (isAnyValue(value)) {
      // 通配值：类型由填入位置的参数决定，不求值。
      const selected = param.type.kind === 'static' ? paramSelectedType(param) : undefined;
      const element = selected ? elementTypeOrSelf(selected) : undefined;
      return element ? { kind: 'any', type: element } : { kind: 'none' };
    }
    const expected = param.type.kind === 'static' ? paramSelectedType(param) : undefined;
    const result = ctx.services.evaluateValue(value.node, ctx, expected);
    if (!result.ok) return { kind: 'none' };
    if (Array.isArray(result.value)) return { kind: 'list', values: result.value };
    return { kind: 'scalar', value: result.value, type: expected };
  }
  return { kind: 'none' };
}

export function resolveParams(
  def: ComponentDef,
  node: ComponentNodeObject,
  ctx: TriggerEvalContext,
): ResolvedComponent {
  const flat = flattenParamValues(node.params);
  const params: Record<string, ParamRequirement> = {};
  for (const param of def.params) {
    if (param.dynamicGroup) continue;
    const value = flat[param.key];
    if (!value) continue;
    if (!isParamActive(param, def, flat)) continue;
    params[param.key] = resolveParamValue(value, param, ctx);
  }
  return { def, node, params };
}

function declaresList(param: ParamDef): boolean {
  if (param.type.kind !== 'static') return false;
  return param.type.accepted.some((type) => parseGenericTypeId(type)?.kind === 'List');
}

function toResolved(requirement: ParamRequirement): ResolvedParam {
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
      throw new Error('none 不能生成参数组合');
  }
}

/** 单次展开的组合上限：超出按遍历顺序静默截断（确定性，不报错）。 */
export const MAX_PARAM_COMBINATIONS = 1024;

const RELATION_CACHE = new WeakMap<ComponentDef, ParamRelationNode | null>();

/** 关系式解析缓存；未声明或无法解析时返回 undefined（spec 校验会报语法错误）。 */
export function paramRelationOf(def: ComponentDef): ParamRelationNode | undefined {
  if (!def.paramRelation) return undefined;
  const cached = RELATION_CACHE.get(def);
  if (cached !== undefined) return cached ?? undefined;
  try {
    const tree = parseParamRelation(def.paramRelation);
    RELATION_CACHE.set(def, tree);
    return tree;
  } catch {
    RELATION_CACHE.set(def, null);
    return undefined;
  }
}

interface Expansion {
  /** 该子式产生的局部参数组合。 */
  items: ResolvedParams[];
  /** 只由缺省/未激活参数构成：不占列表维度（zip 时跳过）。 */
  neutral: boolean;
  /** 通配值（any_value）：不占列表维度、在每个组合里重复（zip 时跳过长度）。 */
  broadcast?: boolean;
  /** 空列表或失败值组件：整个展开不产生组合。 */
  empty?: boolean;
}

/**
 * 列表值的实际类型：用值的声明类型；无标签时按"声明层数 + 值层数"推断
 * （与校验侧的 inferValueTypeFromShape 同规则，与具体类型无关）。
 */
function incomingListType(
  param: ParamDef | undefined,
  requirement: Extract<ParamRequirement, { kind: 'list' }>,
): TypeId | undefined {
  if (requirement.type) return requirement.type;
  return inferValueTypeFromShape(param ? paramSelectedType(param) : undefined, requirement.values);
}

/**
 * 列表值解释（规则 2）：
 * - 参数声明含该列表类型（List<T>）→ 整表直填，作为长度 1 的一项；
 * - 否则按元素升格：参数声明的是元素类型 T（含 List<T> 参数收到 List<List<T>>）→ 逐项展开。
 * 元素本身是数组时，每项以 List<T> 形式交给 handler。
 */
function listOptions(
  param: ParamDef | undefined,
  requirement: Extract<ParamRequirement, { kind: 'list' }>,
): ResolvedParam[] {
  const declared = param && param.type.kind === 'static' ? param.type.accepted : [];
  const listType = incomingListType(param, requirement);
  if (listType) {
    if (declared.some((type) => isAssignable(listType, type))) return [toResolved(requirement)];
  } else if (param && declaresList(param)) {
    // 动态类型参数：沿用旧判定（整表参数不展开）。
    return [toResolved(requirement)];
  }
  return requirement.values
    .slice(0, MAX_PARAM_COMBINATIONS)
    .map((value): ResolvedParam =>
      Array.isArray(value) ? { kind: 'list', values: value } : { kind: 'value', value },
    );
}

/** 一个参数在一次组合中的候选值；空数组表示该参数不产生组合（空列表）。 */
export function paramOptions(
  param: ParamDef | undefined,
  requirement: ParamRequirement,
): ResolvedParam[] {
  return requirement.kind === 'list' ? listOptions(param, requirement) : [toResolved(requirement)];
}

function expandParam(
  key: string,
  param: ParamDef | undefined,
  requirement: ParamRequirement | undefined,
): Expansion {
  if (!requirement) return { items: [{}], neutral: true };
  if (requirement.kind === 'none') return { items: [], neutral: false, empty: true };
  const options = paramOptions(param, requirement);
  if (options.length === 0) return { items: [], neutral: false, empty: true };
  const items = options.map((option) => ({ [key]: option }));
  return { items, neutral: false, broadcast: requirement.kind === 'any' };
}

function expandProduct(children: Expansion[]): Expansion {
  if (children.some((child) => child.empty)) return { items: [], neutral: false, empty: true };
  let items: ResolvedParams[] = [{}];
  let neutral = true;
  let broadcast = true;
  for (const child of children) {
    if (child.neutral) continue;
    neutral = false;
    if (!child.broadcast) broadcast = false;
    if (child.items.length === 0) return { items: [], neutral: false, empty: true };
    const next: ResolvedParams[] = [];
    outer: for (const left of items) {
      for (const right of child.items) {
        if (next.length >= MAX_PARAM_COMBINATIONS) break outer;
        next.push({ ...left, ...right });
      }
    }
    items = next;
  }
  return { items, neutral, broadcast: !neutral && broadcast };
}

function expandZip(children: Expansion[]): Expansion {
  if (children.some((child) => child.empty)) return { items: [], neutral: false, empty: true };
  // 通配值（any_value）不占下标：不参与取最短，在每个下标重复；只有通配时退化为 1 个组合。
  const active = children.filter((child) => !child.neutral && !child.broadcast);
  const broadcasts = children.filter((child) => child.broadcast);
  if (active.length === 0) {
    if (broadcasts.length === 0) return { items: [{}], neutral: true };
    const merged: ResolvedParams = {};
    for (const child of broadcasts) Object.assign(merged, child.items[0]);
    return { items: [merged], neutral: false, broadcast: true };
  }
  // 标量也是长度 1 的列表：任何一项短于列表长度都会截断（只取最短的前 N 项）。
  const length = Math.min(
    MAX_PARAM_COMBINATIONS,
    ...active.map((child) => child.items.length),
  );
  const items: ResolvedParams[] = [];
  for (let index = 0; index < length; index += 1) {
    const merged: ResolvedParams = {};
    for (const child of children) {
      if (child.neutral) continue;
      Object.assign(merged, child.broadcast ? child.items[0] : child.items[index]);
    }
    items.push(merged);
  }
  return { items, neutral: false };
}

/**
 * 按 op 声明的参数关系展开组合；未声明关系时返回 undefined，调用方走旧的笛卡尔积。
 * `pin` 用于条件投影：把某个参数固定成指定标量，其余参数仍按关系式展开。
 */
export function relationCombinations(
  def: ComponentDef,
  requirements: Record<string, ParamRequirement>,
  pin?: Record<string, ParamRequirement>,
): ResolvedParams[] | undefined {
  const tree = paramRelationOf(def);
  if (!tree) return undefined;
  for (const requirement of Object.values(requirements)) {
    if (requirement.kind === 'none') return [];
  }
  const paramsByKey = new Map(def.params.map((param) => [param.key, param]));
  const used = new Set<string>();
  const expand = (node: ParamRelationNode): Expansion => {
    if (node.kind === 'param') {
      used.add(node.key);
      return expandParam(node.key, paramsByKey.get(node.key), pin?.[node.key] ?? requirements[node.key]);
    }
    const children = node.items.map(expand);
    return node.kind === 'product' ? expandProduct(children) : expandZip(children);
  };

  let result = expand(tree);
  // 关系式未覆盖的参数（strict 校验会拦；这里防御性追加，避免运行期丢参数）。
  for (const param of def.params) {
    if (used.has(param.key)) continue;
    const requirement = pin?.[param.key] ?? requirements[param.key];
    if (!requirement) continue;
    result = expandProduct([result, expandParam(param.key, param, requirement)]);
  }
  return result.empty ? [] : result.items;
}

/**
 * 参数组合展开：
 * - 声明了 paramRelation：按关系式组合（`*` 积 / `+` 下标配对，超上限静默截断）；
 * - 未声明：全笛卡尔积（原行为）；
 * - 声明为 List<T> 的参数保留整表交给 handler；
 * - 标量参数收到 List<T> 时按元素展开（list 升格）；
 * - 任一无值参数（none）或空列表 → 不产生组合。
 */
export function forEachCombination(
  resolved: ResolvedComponent,
  visit: (params: ResolvedParams) => void,
): void {
  const related = relationCombinations(resolved.def, resolved.params);
  if (related) {
    for (const params of related) visit(params);
    return;
  }

  let combos: ResolvedParams[] = [{}];
  for (const param of resolved.def.params) {
    const requirement = resolved.params[param.key];
    if (!requirement) continue;
    const expansion = expandParam(param.key, param, requirement);
    if (expansion.empty || expansion.items.length === 0) return;
    if (expansion.neutral) continue;
    const next: ResolvedParams[] = [];
    for (const left of combos) {
      for (const right of expansion.items) next.push({ ...left, ...right });
    }
    combos = next;
  }
  for (const params of combos) visit(params);
}

export interface ResolvedPath {
  path: string;
  state: TriggerEvalContext['state'];
  beforeState: TriggerEvalContext['state'];
}

/**
 * state_value / state_assert 的路径解析：模板 + args → 具体路径。
 * args 只接受字面量或值组件；无法解析时返回 null。
 */
export function resolvePath(node: ComponentNodeObject, ctx: TriggerEvalContext): ResolvedPath | null {
  const pathValue = node.params.path;
  if (pathValue?.kind !== 'literal' || typeof pathValue.value !== 'string') return null;
  const template = pathValue.value;
  const argsValue = node.params.args;
  const args: Record<string, string> = {};
  if (argsValue?.kind === 'args') {
    for (const [key, value] of Object.entries(argsValue.fields)) {
      const resolved = resolvePathArg(value, ctx);
      if (resolved === undefined) return null;
      args[key] = String(resolved);
    }
  }
  const path = template.includes('{') ? fillStatePath(template, args) : template;
  const atValue = node.params.at;
  const atBefore = atValue?.kind === 'literal' && atValue.value === 'before';
  return {
    path,
    state: atBefore ? ctx.beforeState : ctx.state,
    beforeState: ctx.beforeState,
  };
}

function resolvePathArg(value: ParamValue, ctx: TriggerEvalContext): LiteralValue | undefined {
  if (value.kind === 'literal') return value.value;
  if (value.kind === 'value') {
    const result = ctx.services.evaluateValue(value.node, ctx);
    return result.ok ? result.value : undefined;
  }
  return undefined;
}

/** 供 handler 读取某个参数的字面量（标量）。 */
export function scalarOf(params: ResolvedParams, key: string): LiteralValue | undefined {
  const value = params[key];
  return value?.kind === 'value' ? value.value : undefined;
}

export function findParamDef(def: ComponentDef, key: string): ParamDef | undefined {
  return findParam(def, key);
}
