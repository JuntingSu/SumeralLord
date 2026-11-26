// op 规格辅助：压缩参数/展示样板，让每个 op 文件只保留自己的语义。
import type {
  ComponentDisplay,
  ConditionDef,
  DisplaySegment,
  EffectDef,
  ParamDef,
  TypeId,
  ValueDef,
} from '../model.js';

export function param(key: string, accepted: TypeId[], options: Partial<ParamDef> = {}): ParamDef {
  return { key, type: { kind: 'static', accepted }, ...options };
}

export function multiParam(
  key: string,
  accepted: TypeId[],
  defaultType: TypeId,
  options: Partial<ParamDef> = {},
): ParamDef {
  return { key, type: { kind: 'static', accepted, defaultType }, ...options };
}

/** T 或 Any<T>；Any 时由框架按域展开。 */
export function anyParam(key: string, element: TypeId, options: Partial<ParamDef> = {}): ParamDef {
  return multiParam(key, [element, `Any<${element}>`], element, options);
}

/** patch 字段：允许 unchanged，默认 unchanged。 */
export function patchParam(key: string, accepted: TypeId[], options: Partial<ParamDef> = {}): ParamDef {
  return {
    key,
    type: { kind: 'static', accepted },
    patch: true,
    modifiers: { allowed: ['unchanged'], default: 'unchanged' },
    ...options,
  };
}

export function listParam(key: string, element: TypeId, options: Partial<ParamDef> = {}): ParamDef {
  return {
    key,
    type: { kind: 'static', accepted: [`List<${element}>`] },
    ...options,
  };
}

export const text = (value: string): DisplaySegment => ({ kind: 'text', text: value });

export const p = (key: string): DisplaySegment => ({ kind: 'param', key });

export const slot = (name: string): DisplaySegment => ({ kind: 'slot', name });

export function group(segments: DisplaySegment[]): DisplaySegment {
  return { kind: 'group', segments };
}

/** 首次出现才展示：key 的值在当前文档内首次出现时展开 segments。 */
export function firstUse(key: string, segments: DisplaySegment[]): DisplaySegment {
  return { kind: 'firstUse', key, segments };
}

export function patchSegment(keys?: string[], fallback?: string): DisplaySegment {
  return { kind: 'patch', keys, fallback };
}

export function listSegment(
  key: string,
  options: { separator?: string; emptyText?: string; max?: number } = {},
): DisplaySegment {
  return { kind: 'list', key, ...options };
}

export function display(label: string, template: DisplaySegment[]): ComponentDisplay {
  return { label, template };
}

export function notImplementedEvaluate(op: string): ConditionDef['evaluate'] {
  return () => {
    throw new Error(`trigger op ${op}: evaluate 尚未实现（P3）`);
  };
}

export function notImplementedExecute(op: string): EffectDef['execute'] {
  return () => {
    throw new Error(`trigger op ${op}: execute 尚未实现（P3）`);
  };
}

export function notImplementedResolve(op: string): ValueDef['resolve'] {
  return () => {
    throw new Error(`trigger op ${op}: resolve 尚未实现（P3）`);
  };
}
