// 条件量词（§6.3）：Any<T> producer 的域枚举与空域判定。
import type { LiteralValue, TypeId } from '../model.js';
import { getTypeDef, parseGenericTypeId } from '../types/catalog.js';
import type { TriggerEvalContext } from './context.js';

function unique<T>(values: readonly T[]): T[] {
  const seen = new Set<T>();
  const out: T[] = [];
  for (const value of values) {
    if (seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

function sortedStrings(values: readonly string[]): string[] {
  return [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** 可枚举域；无限域（int/string）返回空数组，由 anyDomainNonEmpty 单独判定。 */
export function typeDomainValues(typeId: TypeId, ctx: TriggerEvalContext): LiteralValue[] {
  if (parseGenericTypeId(typeId)) return [];

  switch (typeId) {
    case 'tile': {
      const total = ctx.state.rows * ctx.state.columns;
      const tiles: LiteralValue[] = [];
      for (let index = 0; index < total; index += 1) tiles.push(index);
      return tiles;
    }
    case 'seat':
      return ctx.state.forces.filter((force) => force.exists).map((force) => force.seat);
    case 'owner':
      return [...ctx.state.forces.filter((force) => force.exists).map((force) => force.seat), null];
    case 'team':
      return unique(ctx.state.forces.filter((force) => force.exists).map((force) => force.team));
    case 'flag':
      return unique(ctx.state.forces.filter((force) => force.exists).map((force) => force.flag));
    case 'terrain':
      return unique(ctx.state.tiles.map((tile) => tile.terrain));
    case 'triggerId':
      return [...ctx.triggerIds];
    case 'textId':
      return sortedStrings(Object.keys(ctx.state.triggerRuntime?.visibleTexts ?? {}));
    case 'varId':
      return sortedStrings(Object.keys(ctx.state.triggerRuntime?.numberVars ?? {}));
    case 'bool':
      return [false, true];
    case 'phase':
      return ['PREPARE', 'ACTION', 'ADD_POINT', 'END'];
    case 'difficulty':
      return [1, 2, 3, 255];
    case 'position':
      return [1, 2, 3, 4, 5, 6, 7, 8, 9];
    default: {
      const type = getTypeDef(typeId);
      if (type?.shape === 'enum') return (type.values ?? []).map((entry) => entry.value);
      return [];
    }
  }
}

/**
 * Any<T> 的通配判别是否可能为真：
 * int/string 是无限域，视为非空；其余按可枚举域判断。
 */
export function anyDomainNonEmpty(typeId: TypeId, ctx: TriggerEvalContext): boolean {
  if (typeId === 'int' || typeId === 'string') return true;
  return typeDomainValues(typeId, ctx).length > 0;
}
