// op handler 共用的参数取值工具：只处理单次标量，不做 list 升格。
import type { LiteralValue, ResolvedParam } from '../model.js';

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
