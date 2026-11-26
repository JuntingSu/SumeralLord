// 类型偏序与交集（§2.3）：单向、可传递；List 协变；Any 不参与偏序。
import type { TypeId } from '../model.js';
import { getTypeDef, listOf, parseGenericTypeId } from './catalog.js';

const CLOSURE_CACHE = new Map<TypeId, ReadonlySet<TypeId>>();

/** 自反传递闭包：包含自身。 */
export function supertypeClosure(typeId: TypeId): ReadonlySet<TypeId> {
  const cached = CLOSURE_CACHE.get(typeId);
  if (cached) return cached;

  const closure = new Set<TypeId>([typeId]);
  const stack = [...(getTypeDef(typeId)?.supertypes ?? [])];
  while (stack.length > 0) {
    const next = stack.pop() as TypeId;
    if (closure.has(next)) continue;
    closure.add(next);
    for (const supertype of getTypeDef(next)?.supertypes ?? []) stack.push(supertype);
  }

  CLOSURE_CACHE.set(typeId, closure);
  return closure;
}

/**
 * 历史写法兼容：owner 是命名类型，但旧代码/手写 JSON 会用 `Nullable<seat>` 表示同一值域。
 * 只在赋值判定里等价，不改变类型目录本身。
 */
function sameValueType(a: TypeId, b: TypeId): boolean {
  if (a === b) return true;
  return (
    (a === 'owner' && b === 'Nullable<seat>') || (a === 'Nullable<seat>' && b === 'owner')
  );
}

/** 值类型 S 能否填入参数上界 T。Any 只能经 accepted 显式接受。 */
export function isAssignable(from: TypeId, to: TypeId): boolean {
  if (sameValueType(from, to)) return true;

  const fromGeneric = parseGenericTypeId(from);
  const toGeneric = parseGenericTypeId(to);

  if (toGeneric?.kind === 'Any' || fromGeneric?.kind === 'Any') return false;

  if (toGeneric?.kind === 'Nullable') {
    if (fromGeneric?.kind === 'Nullable') {
      return fromGeneric.element === toGeneric.element;
    }
    return isAssignable(from, toGeneric.element);
  }
  if (fromGeneric?.kind === 'Nullable') return false;

  if (toGeneric?.kind === 'List') {
    return fromGeneric?.kind === 'List' && isAssignable(fromGeneric.element, toGeneric.element);
  }
  if (fromGeneric?.kind === 'List') return false;

  return supertypeClosure(from).has(to);
}

/**
 * 参数 accepted 判定。
 * - 实际类型为 Any<E>：只有 accepted 显式列出 Any<E> 才接受。
 * - accepted 含 Any<E>：任何可赋给 E 的具体类型都接受。
 */
export function acceptsType(actual: TypeId, accepted: readonly TypeId[]): boolean {
  const actualGeneric = parseGenericTypeId(actual);
  if (actualGeneric?.kind === 'Any') {
    return accepted.some((candidate) => {
      const parsed = parseGenericTypeId(candidate);
      return parsed?.kind === 'Any' && parsed.element === actualGeneric.element;
    });
  }

  for (const candidate of accepted) {
    const parsed = parseGenericTypeId(candidate);
    if (parsed?.kind === 'Any') {
      if (isAssignable(actual, parsed.element)) return true;
      continue;
    }
    if (isAssignable(actual, candidate)) return true;
  }
  return false;
}

/**
 * 宏 hole 的类型交集（§8.3）。
 * 规则：同类型取自身；子类型优先；Any<T> ∩ T = T；Nullable<T> ∩ T = T；
 * List 递归取元素交集；不同 T 的 Any/Nullable 非法。
 */
export function intersectTypes(a: TypeId, b: TypeId): TypeId | undefined {
  if (a === b) return a;

  const aGeneric = parseGenericTypeId(a);
  const bGeneric = parseGenericTypeId(b);

  if (aGeneric?.kind === 'Any' || bGeneric?.kind === 'Any') {
    const any = aGeneric?.kind === 'Any' ? aGeneric : (bGeneric as { kind: 'Any'; element: TypeId });
    const other = aGeneric?.kind === 'Any' ? b : a;
    if (any.element === other) return other;
    return isAssignable(other, any.element) ? other : undefined;
  }

  if (aGeneric?.kind === 'Nullable' || bGeneric?.kind === 'Nullable') {
    const nullable = aGeneric?.kind === 'Nullable'
      ? aGeneric
      : (bGeneric as { kind: 'Nullable'; element: TypeId });
    const other = aGeneric?.kind === 'Nullable' ? b : a;
    if (nullable.element === other) return other;
    return isAssignable(other, nullable.element) ? other : undefined;
  }

  if (aGeneric?.kind === 'List' && bGeneric?.kind === 'List') {
    const element = intersectTypes(aGeneric.element, bGeneric.element);
    return element ? listOf(element) : undefined;
  }
  if (aGeneric?.kind === 'List' || bGeneric?.kind === 'List') return undefined;

  if (isAssignable(a, b)) return a;
  if (isAssignable(b, a)) return b;
  return undefined;
}

/** 多个 hole 目标的交集；任一为空即无解。 */
export function intersectAll(types: readonly TypeId[]): TypeId | undefined {
  if (types.length === 0) return undefined;
  let current = types[0];
  for (let i = 1; i < types.length; i += 1) {
    const next = intersectTypes(current, types[i]);
    if (!next) return undefined;
    current = next;
  }
  return current;
}
