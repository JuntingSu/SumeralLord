// 参数类型解析：静态 accepted、动态 pathType、多类型选择。
import type { LiteralValue, MapView, ParamDef, TypeId } from '@dl/shared';
import { getTypeDef, paramSelectedType, typeDefault } from '@dl/shared';
import { isMacroNode } from './nodes';
import type { EditorNode, EditorParam } from './types';

/** state path 的 kind → 值类型。 */
export const PATH_KIND_TYPE: Record<string, TypeId> = {
  int: 'int',
  bool: 'bool',
  text: 'string',
  phase: 'phase',
  terrain: 'terrain',
  difficulty: 'difficulty',
  seat: 'seat',
  owner: 'owner',
  intent: 'intentType',
  textVisible: 'bool',
};

/** 动态路径参数（args.<key>）→ 类型。 */
export const ARG_TYPE: Record<string, TypeId> = {
  seat: 'seat',
  tile: 'tile',
  trigger: 'triggerId',
  text: 'textId',
  var: 'varId',
};

export function literalTypeFor(param: ParamDef, value: EditorParam | undefined): TypeId | undefined {
  if (value?.kind === 'literal' && value.type) return value.type;
  return paramSelectedType(param);
}

export function dynamicTypeFor(
  node: EditorNode,
  param: ParamDef,
  mapView: MapView | null,
): TypeId | undefined {
  if (param.type.kind !== 'dynamic') return undefined;
  const expr = param.type.type;
  if (expr.kind === 'pathType' && !isMacroNode(node)) {
    const path = node.params[expr.key];
    if (path?.kind === 'literal' && mapView) {
      const option = mapView.paths().find((entry) => entry.value === path.value);
      const kind = option?.meta?.kind;
      return typeof kind === 'string' ? PATH_KIND_TYPE[kind] : undefined;
    }
  }
  if (expr.kind === 'const') return expr.type;
  if (expr.kind === 'listOf') return 'List<int>';
  return undefined;
}

export function acceptedTypesFor(
  node: EditorNode,
  param: ParamDef,
  mapView: MapView | null,
): TypeId[] {
  if (param.type.kind === 'static') return param.type.accepted;
  const resolved = dynamicTypeFor(node, param, mapView);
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
