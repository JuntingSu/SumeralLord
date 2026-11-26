// 参数类型解析：静态 accepted、动态 pathType。
// 单一事实来源：state path 的 kind/arg → 类型全部来自 shared 的 state-paths，这里不再保留副本。
import type { LiteralValue, MapView, ParamDef, TypeId } from '@dl/shared';
import { getTypeDef, paramSelectedType, statePathValueType, typeDefault } from '@dl/shared';
import { isMacroNode } from './nodes';
import type { EditorContext, EditorNode, EditorParam } from './types';

export function literalTypeFor(param: ParamDef, value: EditorParam | undefined): TypeId | undefined {
  if (value?.kind === 'literal' && value.type) return value.type;
  return paramSelectedType(param);
}

export function dynamicTypeFor(node: EditorNode, param: ParamDef): TypeId | undefined {
  if (param.type.kind !== 'dynamic') return undefined;
  const expr = param.type.type;
  if (expr.kind === 'pathType' && !isMacroNode(node)) {
    const path = node.params[expr.key];
    if (path?.kind === 'literal' && typeof path.value === 'string') {
      return statePathValueType(path.value);
    }
  }
  if (expr.kind === 'const') return expr.type;
  if (expr.kind === 'listOf') return 'List<int>';
  return undefined;
}

export function acceptedTypesFor(node: EditorNode, param: ParamDef): TypeId[] {
  if (param.type.kind === 'static') return param.type.accepted;
  const resolved = dynamicTypeFor(node, param);
  return resolved ? [resolved] : [];
}

export function defaultValueFor(typeId: TypeId | undefined, mapView: MapView | null): LiteralValue {
  if (!typeId) return 0;
  const value = typeDefault(typeId, { map: mapView ?? undefined, context: 'map' });
  return value ?? 0;
}

export function parseLiteral(typeId: TypeId, raw: string): LiteralValue {
  if (raw === 'null') return null;
  const type = getTypeDef(typeId);
  if (type?.runtimeType === 'number') {
    const value = Number(raw);
    return Number.isFinite(value) ? value : 0;
  }
  if (type?.runtimeType === 'boolean') return raw === 'true';
  return raw;
}

/** 编辑器侧默认值上下文（按宿主 context 区分 map/terrain）。 */
export function defaultContextOf(
  context: EditorContext,
  mapView: MapView | null,
): { map?: MapView; context: 'map' | 'terrain' } {
  return {
    ...(mapView ? { map: mapView } : {}),
    context: context === 'terrain' ? 'terrain' : 'map',
  };
}
