// TypeExpr 求值与 provides 推导（§2.4）。
import type { ConditionDef, TypeEnv, TypeExpr, TypeId, TypeTest, ValueDef } from '../model.js';
import { allGamestateFields, gamestateSupported } from '../gamestate.js';
import { listOf, parseGenericTypeId } from './catalog.js';
import { isAssignable } from './order.js';

export function evalTypeTest(test: TypeTest, env: TypeEnv): boolean {
  switch (test.kind) {
    case 'paramIs':
      return env.types[test.key] === test.type;
    case 'paramIsAny':
      return env.modes?.[test.key] === 'any' && env.types[test.key] === test.element;
    case 'and':
      return test.tests.every((inner) => evalTypeTest(inner, env));
    case 'not':
      return !evalTypeTest(test.test, env);
  }
}

/**
 * 求值 TypeExpr。
 * `if` 分支必须可比（一个可赋给另一个），输出取更一般者；不可比返回 undefined。
 */
export function evalTypeExpr(expr: TypeExpr, env: TypeEnv): TypeId | undefined {
  switch (expr.kind) {
    case 'const':
      return expr.type;
    case 'param':
      return env.types[expr.key];
    case 'pathType':
      return env.pathTypes?.[expr.key];
    case 'cid':
      return env.cidTypes?.[expr.key];
    case 'listOf': {
      const element = evalTypeExpr(expr.of, env);
      return element ? listOf(element) : undefined;
    }
    case 'if': {
      const thenType = evalTypeExpr(expr.then, env);
      const elseType = evalTypeExpr(expr.else, env);
      if (!thenType || !elseType) return undefined;
      if (thenType === elseType) return thenType;
      if (isAssignable(thenType, elseType)) return elseType;
      if (isAssignable(elseType, thenType)) return thenType;
      return undefined;
    }
  }
}

/** List<U> → U；其他类型原样返回。 */
export function elementTypeOrSelf(typeId: TypeId): TypeId {
  const parsed = parseGenericTypeId(typeId);
  return parsed?.kind === 'List' ? parsed.element : typeId;
}

/**
 * 条件投影列表的类型（A1 / §6.3）：
 * listFrom 参数为 Any<T> 时 T = 元素类型；否则 T = 参数类型（List<U> 取 U）。
 */
export function conditionListType(def: ConditionDef, env: TypeEnv): TypeId | undefined {
  const from = def.listFrom;
  if (!from) return undefined;
  const key = typeof from === 'string' ? from : from.arg;
  const selected = env.types[key];
  if (!selected) return undefined;
  if (env.modes?.[key] === 'any') return listOf(selected);
  return listOf(elementTypeOrSelf(selected));
}

/** 值组件的输出类型。 */
export function valueOutputType(def: ValueDef, env: TypeEnv): TypeId | undefined {
  return evalTypeExpr(def.provides.value, env);
}

/**
 * 值组件**可能**输出的类型集合：只用于"能不能绑到这个槽"的判定。
 * 目前只有 state_value 这种 `provides.pathType` 的组件需要——它的实际类型由所选路径决定，
 * 绑定阶段还不知道路径，因此按路径表里可能出现的类型取并集。
 */
export function valuePossibleOutputTypes(def: ValueDef): TypeId[] {
  if (def.provides.value.kind !== 'pathType') return [];
  const types = new Set<TypeId>();
  for (const field of allGamestateFields()) {
    if (!gamestateSupported(field)) continue;
    types.add(field.type);
  }
  return [...types];
}
