// 特殊参数控件注册表：op+paramKey 专属 > typeId > widget > 通用。
import type { ComponentType } from 'react';
import type { ComponentFamily, TypeId } from '@dl/shared';
import type { EditorContext } from '../model/types';
import type { ParamControlProps } from '../ui/types';

export interface ParamInputMatch {
  context: EditorContext;
  family: ComponentFamily;
  op: string;
  paramKey: string;
  typeId: TypeId;
}

export interface ParamInputDescriptor {
  id: string;
  /** 越大越优先；专属 10 / typeId 5 / widget 1 */
  priority?: number;
  match(args: ParamInputMatch): boolean;
  Control: ComponentType<ParamControlProps>;
  picker?: string;
}

const REGISTRY: ParamInputDescriptor[] = [];

export function registerParamInput(descriptor: ParamInputDescriptor): void {
  const index = REGISTRY.findIndex((entry) => entry.id === descriptor.id);
  if (index >= 0) REGISTRY[index] = descriptor;
  else REGISTRY.push(descriptor);
}

export function resolveParamInput(args: ParamInputMatch): ParamInputDescriptor | undefined {
  let best: ParamInputDescriptor | undefined;
  for (const descriptor of REGISTRY) {
    if (!descriptor.match(args)) continue;
    if (!best || (descriptor.priority ?? 0) > (best.priority ?? 0)) best = descriptor;
  }
  return best;
}

export function listParamInputs(): ParamInputDescriptor[] {
  return [...REGISTRY];
}

/** 测试隔离用。 */
export function clearParamInputs(): void {
  REGISTRY.length = 0;
}
