// 参数实例工具：patch 展平/分组、activeWhen、ParamValue 判定。
import type {
  ComponentDef,
  LiteralValue,
  ParamDef,
  ParamPredicate,
  ParamValue,
  TypeId,
} from './model.js';
import { parseGenericTypeId } from './types/catalog.js';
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

export function isAnyLiteral(value: ParamValue | undefined): boolean {
  return value?.kind === 'literal' && !!value.type && parseGenericTypeId(value.type)?.kind === 'Any';
}

export function anyElementOf(value: ParamValue | undefined): TypeId | undefined {
  if (value?.kind !== 'literal' || !value.type) return undefined;
  const parsed = parseGenericTypeId(value.type);
  return parsed?.kind === 'Any' ? parsed.element : undefined;
}

/** 声明类型：字面量自带 type 优先；否则取参数选中的类型。 */
export function declaredTypeOf(value: ParamValue | undefined, param: ParamDef): TypeId | undefined {
  if (!value || value.kind !== 'literal') return undefined;
  return value.type ?? paramSelectedType(param);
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
  if ('paramIsAny' in predicate) {
    return anyElementOf(flat[predicate.paramIsAny.param]) === predicate.paramIsAny.element;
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
  if ('paramIsAny' in predicate) return [predicate.paramIsAny.param];
  if ('present' in predicate) return [predicate.present.param];
  if ('and' in predicate) return predicate.and.flatMap(predicateParams);
  if ('or' in predicate) return predicate.or.flatMap(predicateParams);
  if ('not' in predicate) return predicateParams(predicate.not);
  return [];
}
