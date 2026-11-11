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
import { anyElementOf, findParam, flattenParamValues, isAnyLiteral, isParamActive } from '../params.js';
import { fillStatePath } from '../state-paths.js';
import { parseGenericTypeId } from '../types/catalog.js';
import { paramSelectedType } from '../types/param-type.js';
import type { TriggerEvalContext } from './context.js';

export type ParamRequirement =
  | { kind: 'scalar'; value: LiteralValue; type?: TypeId }
  | { kind: 'modifier'; modifier: ParamModifier }
  | { kind: 'list'; values: LiteralValue[] }
  | { kind: 'any'; type: TypeId }
  | { kind: 'none' };

export interface ResolvedComponent {
  def: ComponentDef;
  node: ComponentNodeObject;
  params: Record<string, ParamRequirement>;
}

function isRelativeLiteral(value: LiteralValue): value is { q: number; r: number } {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Number.isInteger((value as { q?: unknown }).q) &&
    Number.isInteger((value as { r?: unknown }).r)
  );
}

/** anchor + 轴向偏移 → 绝对地块；越界/无 anchor 返回 null。 */
export function absoluteRelativeTile(
  relative: { q: number; r: number },
  ctx: TriggerEvalContext,
): number | null {
  const anchor = ctx.anchor;
  if (anchor === undefined) return null;
  const { rows, columns, cylindrical } = ctx.state;
  if (columns <= 0) return null;
  const anchorRow = Math.floor(anchor / columns);
  const anchorCol = anchor % columns;
  const anchorQ = anchorCol - ((anchorRow - (anchorRow & 1)) >> 1);
  const row = anchorRow + relative.r;
  if (row < 0 || row >= rows) return null;
  let col = anchorQ + relative.q + ((row - (row & 1)) >> 1);
  if (col < 0 || col >= columns) {
    if (!cylindrical) return null;
    col = ((col % columns) + columns) % columns;
  }
  return row * columns + col;
}

function mapRelativeValue(value: LiteralValue, ctx: TriggerEvalContext): LiteralValue | null {
  if (!isRelativeLiteral(value)) return value;
  return absoluteRelativeTile(value, ctx);
}

function mapRelativeList(values: LiteralValue[], ctx: TriggerEvalContext): LiteralValue[] {
  const out: LiteralValue[] = [];
  for (const value of values) {
    const mapped = mapRelativeValue(value, ctx);
    if (mapped !== null) out.push(mapped);
  }
  return out;
}

function resolveParamValue(
  value: ParamValue,
  param: ParamDef,
  ctx: TriggerEvalContext,
): ParamRequirement {
  if (value.kind === 'modifier') return { kind: 'modifier', modifier: value.modifier };
  if (value.kind === 'literal') {
    if (isAnyLiteral(value)) {
      const element = anyElementOf(value);
      return element ? { kind: 'any', type: element } : { kind: 'none' };
    }
    if (isRelativeLiteral(value.value)) {
      const absolute = absoluteRelativeTile(value.value, ctx);
      return absolute === null ? { kind: 'none' } : { kind: 'scalar', value: absolute, type: 'tile' };
    }
    if (Array.isArray(value.value)) {
      const list = mapRelativeList(value.value, ctx);
      return { kind: 'list', values: list };
    }
    return {
      kind: 'scalar',
      value: value.value,
      type: value.type ?? paramSelectedType(param),
    };
  }
  if (value.kind === 'value') {
    const expected = param.type.kind === 'static' ? paramSelectedType(param) : undefined;
    const result = ctx.services.evaluateValue(value.node, ctx, expected);
    if (!result.ok) return { kind: 'none' };
    if (Array.isArray(result.value)) return { kind: 'list', values: mapRelativeList(result.value, ctx) };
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

/**
 * 笛卡尔积展开：
 * - 声明为 List<T> 的参数保留整表交给 handler；
 * - 标量参数收到 List<T> 时按元素展开（list 升格）；
 * - 任一无值参数（none）或空列表 → 不产生组合。
 */
export function forEachCombination(
  resolved: ResolvedComponent,
  visit: (params: ResolvedParams) => void,
): void {
  const axes: Array<{ key: string; options: ParamRequirement[] }> = [];
  for (const param of resolved.def.params) {
    const requirement = resolved.params[param.key];
    if (!requirement) continue;
    if (requirement.kind === 'none') return;
    if (requirement.kind === 'list') {
      if (declaresList(param)) {
        axes.push({ key: param.key, options: [requirement] });
      } else {
        if (requirement.values.length === 0) return;
        axes.push({
          key: param.key,
          options: requirement.values.map((value) => ({ kind: 'scalar', value })),
        });
      }
      continue;
    }
    axes.push({ key: param.key, options: [requirement] });
  }

  const cursor = axes.map(() => 0);
  const emit = () => {
    const params: ResolvedParams = {};
    axes.forEach((axis, index) => {
      params[axis.key] = toResolved(axis.options[cursor[index]]);
    });
    visit(params);
  };
  const walk = (index: number) => {
    if (index === axes.length) {
      emit();
      return;
    }
    for (let i = 0; i < axes[index].options.length; i += 1) {
      cursor[index] = i;
      walk(index + 1);
    }
  };
  walk(0);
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
  if (value.kind === 'literal') {
    if (isRelativeLiteral(value.value)) {
      return absoluteRelativeTile(value.value, ctx) ?? undefined;
    }
    return value.value;
  }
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
