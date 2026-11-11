// 默认值三层（§2.5）：TypeDef.default → ParamDef.default → 组件 defaultConfig。
import type { MapView } from '../domains.js';
import type {
  ComponentDef,
  LiteralValue,
  ParamDefault,
  ParamDef,
  ParamValue,
  TypeId,
} from '../model.js';
import { evalParamPredicate, groupParamValues } from '../params.js';
import { getTypeDef, listOf, parseGenericTypeId } from './catalog.js';
import { paramSelectedType } from './param-type.js';

export interface DefaultContext {
  map?: MapView;
  context: 'map' | 'terrain';
  /** textId / varId 的生成器；编辑器与地图校验各自注入 */
  generateId?: (kind: 'text' | 'var') => string;
}

function mapProvidedDefault(typeId: TypeId, map: MapView | undefined): LiteralValue | undefined {
  if (!map) return undefined;
  switch (typeId) {
    case 'tile':
      return map.containsTile(0) ? 0 : map.tiles()[0]?.value;
    case 'seat':
      return map.seats()[0]?.value;
    case 'owner':
      return null;
    case 'team':
      return map.teams()[0]?.value;
    case 'flag':
      return map.flags()[0]?.value ?? 0;
    case 'terrain':
      return map.terrains()[0]?.value;
    case 'triggerId':
      return map.triggers()[0]?.value;
    case 'valueCid':
      return map.valueCids()[0]?.value;
    default:
      return undefined;
  }
}

/** 字面量槽位兜底默认值；Any 无默认，Nullable/List 分别取 null/[]。 */
export function typeDefault(typeId: TypeId, ctx: DefaultContext): LiteralValue | undefined {
  const generic = parseGenericTypeId(typeId);
  if (generic?.kind === 'List') return [];
  if (generic?.kind === 'Any') return undefined;
  if (generic?.kind === 'Nullable') return null;

  const type = getTypeDef(typeId);
  if (!type) return undefined;

  if (type.defaultProvider === 'generated') {
    if (typeId === 'textId') return ctx.generateId?.('text');
    if (typeId === 'varId') return ctx.generateId?.('var');
    return undefined;
  }

  if (type.defaultProvider === 'map') {
    const fromMap = mapProvidedDefault(typeId, ctx.map);
    if (fromMap !== undefined) return fromMap;
  }

  return type.default;
}

/** 多类型参数选中 defaultType；单类型取 accepted[0]。 */
export { paramSelectedType };

/** ParamDef 层默认值；动态类型参数由 path 上下文提供，这里返回 undefined。 */
export function paramDefault(param: ParamDef, ctx: DefaultContext): ParamDefault | undefined {
  if (param.default) return param.default;
  if (param.modifiers?.default) {
    return { kind: 'modifier', modifier: param.modifiers.default };
  }
  const typeId = paramSelectedType(param);
  if (!typeId) return undefined;
  const value = typeDefault(typeId, ctx);
  return value === undefined ? undefined : { kind: 'value', value };
}

/** 生成默认实例用的序列化参数值；多类型字面量带 type 标签。 */
export function paramLiteralValue(param: ParamDef, ctx: DefaultContext): ParamValue | undefined {
  const fallback = paramDefault(param, ctx);
  if (!fallback) return undefined;
  if (fallback.kind === 'modifier') {
    return { kind: 'modifier', modifier: fallback.modifier };
  }
  const multi = param.type.kind === 'static' && param.type.accepted.length > 1;
  const selected = paramSelectedType(param);
  if (!multi || !selected) return { kind: 'literal', value: fallback.value };
  // 列表字面量带 List<选中类型> 标签，避免与标量混淆
  const type = Array.isArray(fallback.value) ? listOf(selected) : selected;
  return { kind: 'literal', type, value: fallback.value };
}

/**
 * 组件默认配置：只填充激活且能确定默认值的参数。
 * 依赖参数按定义顺序求值；动态参数组（pathArgs）不在这里生成。
 */
export function defaultParamValues(
  def: ComponentDef,
  ctx: DefaultContext,
): Record<string, ParamValue> {
  const flat: Record<string, ParamValue> = {};
  for (const param of def.params) {
    if (param.dynamicGroup) continue;
    if (param.activeWhen && !evalParamPredicate(param.activeWhen, def, flat)) continue;
    const value = paramLiteralValue(param, ctx);
    if (value) flat[param.key] = value;
  }
  return groupParamValues(def, flat);
}
