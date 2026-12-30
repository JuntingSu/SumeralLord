// 参数实例工具：patch 展平/分组、activeWhen、ParamValue 判定。
import type {
  ComponentDef,
  LiteralValue,
  ParamDef,
  ParamPredicate,
  ParamValue,
  TypeId,
} from './model.js';
import { listOf, parseGenericTypeId } from './types/catalog.js';
import { paramSelectedType } from './types/param-type.js';

export function findParam(def: ComponentDef, key: string): ParamDef | undefined {
  return def.params.find((param) => param.key === key);
}

function sameLiteral(a: LiteralValue, b: LiteralValue): boolean {
  if (typeof a === 'object' || typeof b === 'object') {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return Object.is(a, b);
}

export function literalOf(value: ParamValue | undefined): LiteralValue | undefined {
  return value?.kind === 'literal' ? value.value : undefined;
}

export function isPatchValue(value: ParamValue | undefined): value is { kind: 'patch'; fields: Record<string, ParamValue> } {
  return value?.kind === 'patch';
}

/** any_value 值组件：通配值，类型由填入位置的参数决定。 */
export const ANY_VALUE_OP = 'any_value';

export function isAnyValue(value: ParamValue | undefined): boolean {
  return value?.kind === 'value' && 'op' in value.node && value.node.op === ANY_VALUE_OP;
}

/** 声明类型：字面量自带 type 优先；否则取参数选中的类型。 */
export function declaredTypeOf(value: ParamValue | undefined, param: ParamDef): TypeId | undefined {
  if (!value || value.kind !== 'literal') return undefined;
  return value.type ?? paramSelectedType(param);
}

/** List 层数：seat → 0；List<seat> → 1；List<List<seat>> → 2。与具体类型无关。 */
function listDepth(typeId: TypeId | undefined): number {
  let depth = 0;
  let current = typeId;
  for (;;) {
    const parsed = current ? parseGenericTypeId(current) : null;
    if (parsed?.kind !== 'List') return depth;
    depth += 1;
    current = parsed.element;
  }
}

/** 值的数组嵌套层数：标量 → 0；[] → 1；[[..]] → 2。 */
function valueDepth(value: LiteralValue): number {
  if (!Array.isArray(value)) return 0;
  if (value.length === 0) return 1;
  return 1 + valueDepth(value[0]);
}

/**
 * 无类型标签时按"声明层数 + 值层数"推断实际类型（不枚举任何具体类型）：
 * - 层数相同 → 直接填入声明类型 T（含 List<T> 参数收 List<T>）；
 * - 多一层     → 升格：List<T>（含 List<T> 参数收 List<List<T>>）；
 * - 其余       → undefined（形状不合法）。
 */
export function inferValueTypeFromShape(
  selected: TypeId | undefined,
  value: LiteralValue,
): TypeId | undefined {
  if (!selected) return undefined;
  if (!Array.isArray(value)) return selected;
  const declared = listDepth(selected);
  if (value.length === 0) return declared === 0 ? listOf(selected) : selected;
  const depth = valueDepth(value);
  if (depth === declared) return selected;
  if (depth === declared + 1) return listOf(selected);
  return undefined;
}

/** 值的实际类型（含列表形状）：字面量自带 type 优先；否则按声明层数与值的数组层数推断。 */
export function inferredValueType(value: ParamValue | undefined, param: ParamDef): TypeId | undefined {
  if (!value || value.kind !== 'literal') return undefined;
  if (value.type) return value.type;
  return inferValueTypeFromShape(paramSelectedType(param), value.value);
}

/** 把 JSON 的 params.patch 组展平成一维参数表。 */
export function flattenParamValues(
  values: Readonly<Record<string, ParamValue>>,
): Record<string, ParamValue> {
  const flat: Record<string, ParamValue> = {};
  for (const [key, value] of Object.entries(values)) {
    if (key === 'patch' && isPatchValue(value)) {
      Object.assign(flat, value.fields);
    } else {
      flat[key] = value;
    }
  }
  return flat;
}

/** 把一维参数表按 patch 声明重新分组。 */
export function groupParamValues(
  def: ComponentDef,
  flat: Readonly<Record<string, ParamValue>>,
): Record<string, ParamValue> {
  const grouped: Record<string, ParamValue> = {};
  const patchFields: Record<string, ParamValue> = {};
  for (const [key, value] of Object.entries(flat)) {
    const param = findParam(def, key);
    if (param?.patch) patchFields[key] = value;
    else grouped[key] = value;
  }
  if (Object.keys(patchFields).length > 0) {
    grouped.patch = { kind: 'patch', fields: patchFields };
  }
  return grouped;
}

/** activeWhen 只在已解析的一维参数表上判定；依赖参数应由定义顺序保证先出现。 */
export function evalParamPredicate(
  predicate: ParamPredicate,
  def: ComponentDef,
  flat: Readonly<Record<string, ParamValue>>,
): boolean {
  if ('eq' in predicate) {
    return sameLiteral(literalOf(flat[predicate.eq.param]) ?? null, predicate.eq.value);
  }
  if ('in' in predicate) {
    const value = literalOf(flat[predicate.in.param]);
    return value !== undefined && predicate.in.values.some((candidate) => sameLiteral(value, candidate));
  }
  if ('typeIs' in predicate) {
    const param = findParam(def, predicate.typeIs.param);
    if (!param) return false;
    return declaredTypeOf(flat[predicate.typeIs.param], param) === predicate.typeIs.type;
  }
  if ('present' in predicate) {
    return flat[predicate.present.param] !== undefined;
  }
  if ('and' in predicate) {
    return predicate.and.every((inner) => evalParamPredicate(inner, def, flat));
  }
  if ('or' in predicate) {
    return predicate.or.some((inner) => evalParamPredicate(inner, def, flat));
  }
  if ('not' in predicate) {
    return !evalParamPredicate(predicate.not, def, flat);
  }
  return false;
}

export function isParamActive(
  param: ParamDef,
  def: ComponentDef,
  flat: Readonly<Record<string, ParamValue>>,
): boolean {
  return !param.activeWhen || evalParamPredicate(param.activeWhen, def, flat);
}

/** 依赖图需要先激活的参数（registry 校验用）。 */
export function predicateParams(predicate: ParamPredicate): string[] {
  if ('eq' in predicate) return [predicate.eq.param];
  if ('in' in predicate) return [predicate.in.param];
  if ('typeIs' in predicate) return [predicate.typeIs.param];
  if ('present' in predicate) return [predicate.present.param];
  if ('and' in predicate) return predicate.and.flatMap(predicateParams);
  if ('or' in predicate) return predicate.or.flatMap(predicateParams);
  if ('not' in predicate) return predicateParams(predicate.not);
  return [];
}
