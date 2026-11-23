// 用 shared 默认实例创建可编辑节点；同时带回需要登记的嵌套值 master。
import type { ComponentDef, ComponentFamily, MapView } from '@dl/shared';
import { defaultComponentNode } from '@dl/shared';
import { convertNode } from './from-shared';
import type { EditorContext, EditorNode, UidAllocator } from './types';

export interface DefaultNodeResult {
  node: EditorNode;
  values: EditorNode[];
}

export function createDefaultNode(
  def: ComponentDef,
  family: ComponentFamily,
  ids: UidAllocator,
  options: { mapView?: MapView | null; context?: EditorContext } = {},
): DefaultNodeResult {
  const context = options.context === 'terrain' ? 'terrain' : 'map';
  const component = defaultComponentNode(def, { context, map: options.mapView ?? undefined });
  const values: EditorNode[] = [];
  const node = convertNode(component, family, { ids, values, macros: [] });
  return { node, values };
}
