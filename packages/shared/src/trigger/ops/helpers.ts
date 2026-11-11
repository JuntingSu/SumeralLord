// op handler 共用的参数取值工具：只处理单次标量，不做 list 升格。
import type { LiteralValue, ResolvedParam, TextPlacementV4 } from '../model.js';

export function asLiteral(param: ResolvedParam | undefined): LiteralValue | undefined {
  return param?.kind === 'value' ? param.value : undefined;
}

export function asInt(param: ResolvedParam | undefined): number | null {
  const value = asLiteral(param);
  return typeof value === 'number' && Number.isInteger(value) ? value : null;
}

export function asBool(param: ResolvedParam | undefined): boolean | null {
  const value = asLiteral(param);
  return typeof value === 'boolean' ? value : null;
}

export function asString(param: ResolvedParam | undefined): string | null {
  const value = asLiteral(param);
  return typeof value === 'string' ? value : null;
}

export function isAny(param: ResolvedParam | undefined): boolean {
  return param?.kind === 'any';
}

export function listValues(param: ResolvedParam | undefined): LiteralValue[] {
  return param?.kind === 'list' ? param.values : [];
}

/** TILE_OWNER.WILD(0) / BLOCKER(255) 视为中立。 */
export function isNeutralOwner(owner: number): boolean {
  return owner === 0 || owner === 255;
}

/** placement 多类型参数 → 运行时 placement。 */
export function placementOf(param: ResolvedParam | undefined): TextPlacementV4 | null {
  if (param?.kind !== 'value' || typeof param.value !== 'number') return null;
  if (param.type === 'position') return { kind: 'position', position: param.value };
  if (param.type === 'tile') return { kind: 'tile', tile: param.value };
  return param.value >= 1 && param.value <= 9
    ? { kind: 'position', position: param.value }
    : { kind: 'tile', tile: param.value };
}
