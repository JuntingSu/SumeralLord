// 参数选中类型：单类型取 accepted[0]，多类型取 defaultType。
import type { ParamDef, TypeId } from '../model.js';

export function paramSelectedType(param: ParamDef): TypeId | undefined {
  if (param.type.kind !== 'static') return undefined;
  const accepted = param.type.accepted;
  if (accepted.length === 0) return undefined;
  if (accepted.length > 1) return param.type.defaultType;
  return accepted[0];
}
