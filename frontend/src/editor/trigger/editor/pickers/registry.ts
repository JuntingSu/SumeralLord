// 值输入方式（picker）注册表：声明产出类型 / 列表能力 / 适用范围 / 交互内容。
// 填充参数时按页面元素（同节点其它参数、地图、文档）筛选候选；多个候选时由调用方弹选择器。
import type { ComponentType } from 'react';
import type { ComponentFamily, LiteralValue, MapView, ParamDef, TypeId } from '@dl/shared';
import { parseGenericTypeId } from '@dl/shared';
import type { EditorContext, EditorDoc, EditorNode, EditorParam } from '../model/types';
import type { PickerHost } from '../model/profile';
import type { ParamControlProps } from '../ui/types';

/** picker 运行环境：既能描述"填在哪"，也能读取页面元素值。 */
export interface PickerEnv {
  context: EditorContext;
  family?: ComponentFamily;
  op: string;
  paramKey: string;
  paramPath: string;
  param: ParamDef;
  /** 当前字面量类型（多类型参数已选定；列表参数形如 List<T>）。 */
  typeId: TypeId;
  accepted: TypeId[];
  node: EditorNode;
  doc: EditorDoc;
  mapView: MapView | null;
  /** 当前编辑器宿主的交互式拾取能力。 */
  pickers: PickerHost;
  /** 当前参数已有的字面量（拾取器据此预选）。 */
  current?: LiteralValue;
  /** 编辑器上下文锚点（地形规则/地图触发器）；P3 后由值组件「当前坐标」替代。 */
  anchor?: number;
  /** 同节点其它参数（页面元素值）；支持 patch./args. 前缀的当前分组。 */
  readParam(key: string): EditorParam | undefined;
  /** 同节点其它参数的静态字面量；非字面量返回 undefined。 */
  literalOf(key: string): LiteralValue | undefined;
}

/** 列表能力：never 只产标量，always 只产列表，optional 两者皆可。 */
export type PickerListMode = 'never' | 'optional' | 'always';

export interface PickerDescriptor {
  id: string;
  label: string;
  /** 选择器里的补充说明。 */
  hint?: string;
  /** 能产出的字面量类型；'*' 表示通用控件（仅作兜底）。 */
  produces: ReadonlyArray<TypeId | '*'>;
  list: PickerListMode;
  /** 适用编辑器范围；'any' 表示不限制。 */
  scopes: ReadonlyArray<EditorContext> | 'any';
  /** 依赖页面元素值时进一步判定（地图/静态锚点等）。 */
  available?(env: PickerEnv): boolean;
  /** 越大越靠前；不参与"是否弹选择器"的判定。 */
  priority?: number;
  /** 单候选时的内联控件。 */
  Control?: ComponentType<ParamControlProps>;
  /** 交互式拾取；多候选时必须有。返回 null 表示取消。 */
  run?(env: PickerEnv): Promise<LiteralValue | null>;
}

const REGISTRY: PickerDescriptor[] = [];

/** 读取同节点参数；当前 path 位于 patch./args. 分组时先查该分组。 */
export function nodeParamOf(node: EditorNode, path: string, key: string): EditorParam | undefined {
  const head = path.split('.')[0];
  if (head === 'patch') {
    const group = node.params.patch;
    if (group?.kind === 'patch') return group.fields[key] ?? node.params[key];
  }
  if (head === 'args') {
    const group = node.params.args;
    if (group?.kind === 'args') return group.fields[key] ?? node.params[key];
  }
  return node.params[key];
}

export function registerPicker(descriptor: PickerDescriptor): void {
  const index = REGISTRY.findIndex((entry) => entry.id === descriptor.id);
  if (index >= 0) REGISTRY[index] = descriptor;
  else REGISTRY.push(descriptor);
}

export function listPickers(): PickerDescriptor[] {
  return [...REGISTRY];
}

/** 测试隔离用。 */
export function clearPickers(): void {
  REGISTRY.length = 0;
}

function inScope(descriptor: PickerDescriptor, context: EditorContext): boolean {
  return descriptor.scopes === 'any' || descriptor.scopes.includes(context);
}

function producesType(descriptor: PickerDescriptor, typeId: TypeId): boolean {
  if (descriptor.produces.includes('*')) return true;
  if (descriptor.produces.includes(typeId)) return true;
  // List<T> 槽位：按元素类型匹配（picker 的列表能力另行判定）。
  const parsed = parseGenericTypeId(typeId);
  if (parsed?.kind === 'List') return descriptor.produces.includes(parsed.element);
  return false;
}

function listCompatible(descriptor: PickerDescriptor, typeId: TypeId): boolean {
  const parsed = parseGenericTypeId(typeId);
  if (parsed?.kind === 'List') return descriptor.list !== 'never';
  return descriptor.list !== 'always';
}

function matches(descriptor: PickerDescriptor, env: PickerEnv): boolean {
  if (!inScope(descriptor, env.context)) return false;
  if (!producesType(descriptor, env.typeId)) return false;
  if (!listCompatible(descriptor, env.typeId)) return false;
  if (descriptor.available && !descriptor.available(env)) return false;
  return true;
}

/**
 * 当前参数位的候选 picker（按 priority 降序）。
 * 返回空数组表示没有专用输入方式，由调用方退回通用字面量控件。
 */
export function resolvePickers(env: PickerEnv): PickerDescriptor[] {
  return REGISTRY.filter((descriptor) => matches(descriptor, env)).sort(
    (left, right) => (right.priority ?? 0) - (left.priority ?? 0),
  );
}

/** 按 id 取某候选（选择器回传 id 后使用）。 */
export function findPicker(id: string): PickerDescriptor | undefined {
  return REGISTRY.find((descriptor) => descriptor.id === id);
}
