// 级联裁剪：槽位可接受类型集反向裁剪多类型参数的候选。
import type { ComponentDef, TypeEnv, TypeId } from '@dl/shared';
import {
  acceptsType,
  conditionListType,
  evalTypeExpr,
  paramSelectedType,
  parseGenericTypeId,
  valuePossibleOutputTypes,
} from '@dl/shared';

function slotAccepts(output: TypeId, accepted: readonly TypeId[]): boolean {
  if (acceptsType(output, accepted)) return true;
  const parsed = parseGenericTypeId(output);
  return parsed?.kind === 'List' ? acceptsType(parsed.element, accepted) : false;
}

/** 组件在给定 TypeEnv 下的输出类型；effect 无输出。 */
export function outputType(def: ComponentDef, env: TypeEnv): TypeId | undefined {
  if (def.family === 'value') return evalTypeExpr(def.provides.value, env);
  if (def.family === 'condition') {
    if (def.listFrom) return conditionListType(def, env);
    return 'bool';
  }
  return undefined;
}

function defaultEnv(def: ComponentDef, base: TypeEnv): TypeEnv {
  const types = { ...base.types };
  for (const param of def.params) {
    if (param.type.kind !== 'static') continue;
    const selected = paramSelectedType(param);
    if (!selected) continue;
    if (parseGenericTypeId(selected)?.kind === 'Any') continue;
    types[param.key] = selected;
  }
  return { ...base, types };
}

const MEMO = new Map<string, Record<string, TypeId[]>>();

/**
 * 每个参数独立裁剪：保留能让组件输出落入槽位接受集的候选类型。
 * 不跟踪参数组合相关性；无解的参数返回空数组，由调用方拒绝填入。
 */
export function cascadeParamTypes(
  def: ComponentDef,
  accepted: readonly TypeId[],
  baseEnv: TypeEnv = { types: {} },
): Record<string, TypeId[]> {
  const key = `${def.family}:${def.op}:${accepted.join('|')}:${JSON.stringify(baseEnv)}`;
  const cached = MEMO.get(key);
  if (cached) return cached;

  const defaults = defaultEnv(def, baseEnv);
  const result: Record<string, TypeId[]> = {};

  for (const param of def.params) {
    if (param.type.kind !== 'static') {
      result[param.key] = [];
      continue;
    }
    const candidates = param.type.accepted.filter(
      (candidate) => parseGenericTypeId(candidate)?.kind !== 'Any',
    );
    if (def.family === 'effect' || candidates.length <= 1) {
      result[param.key] = [...param.type.accepted];
      continue;
    }
    result[param.key] = candidates.filter((candidate) => {
      const env: TypeEnv = { ...defaults, types: { ...defaults.types, [param.key]: candidate } };
      const output = outputType(def, env);
      return output ? slotAccepts(output, accepted) : false;
    });
  }

  MEMO.set(key, result);
  return result;
}

/** 组件能否填入目标槽位（每个参数至少有一个候选）。 */
export function canFill(
  def: ComponentDef,
  accepted: readonly TypeId[],
  baseEnv: TypeEnv = { types: {} },
): boolean {
  if (def.family === 'effect') return true;
  if (def.family === 'value') {
    // state_value 的输出类型由所选路径决定，绑定阶段按"可能输出的类型"取并集判定。
    const possible = valuePossibleOutputTypes(def);
    if (possible.length > 0) return possible.some((type) => slotAccepts(type, accepted));
    // condition_value 的布尔/列表由内部条件决定；列表元素类型留给校验判定。
    if (def.op === 'condition_value') {
      return accepted.some((type) => type === 'bool' || parseGenericTypeId(type)?.kind === 'List');
    }
  }

  const cascaded = cascadeParamTypes(def, accepted, baseEnv);
  const multi = def.params.filter(
    (param) => param.type.kind === 'static' && param.type.accepted.length > 1,
  );
  for (const param of multi) {
    if ((cascaded[param.key] ?? []).length === 0) return false;
  }

  const defaults = defaultEnv(def, baseEnv);
  const testSelection = (index: number, types: Record<string, TypeId>): boolean => {
    if (index === multi.length) {
      const env: TypeEnv = { ...defaults, types: { ...defaults.types, ...types } };
      const output = outputType(def, env);
      return output ? slotAccepts(output, accepted) : false;
    }
    const param = multi[index];
    for (const candidate of cascaded[param.key] ?? []) {
      if (testSelection(index + 1, { ...types, [param.key]: candidate })) return true;
    }
    return false;
  };

  if (def.family === 'condition') {
    const output = outputType(def, defaults);
    return output ? slotAccepts(output, accepted) : false;
  }
  return testSelection(0, {});
}
