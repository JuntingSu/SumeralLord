// 参数槽的 picker 环境：把 SlotModel 转成已有的 PickerEnv（含页面元素值读取）。
import type { LiteralValue } from '@dl/shared';
import type { PickerHost } from '../../model/profile';
import { nodeParamOf, type PickerEnv } from '../../pickers/registry';
import type { SlotModel } from './model';

export function buildPickerEnv(
  slot: SlotModel,
  current: LiteralValue | undefined,
  pickers: PickerHost,
): PickerEnv {
  const readParam = (key: string) => nodeParamOf(slot.node, slot.path, key);
  return {
    context: slot.context,
    family: slot.node.kind === 'component' ? slot.node.family : undefined,
    op: slot.node.kind === 'component' ? slot.node.op : '',
    paramKey: slot.param.key,
    paramPath: slot.path,
    param: slot.param,
    typeId: slot.typeId ?? 'int',
    accepted: slot.accepted,
    node: slot.node,
    doc: slot.doc,
    mapView: slot.mapView,
    pickers,
    current,
    readParam,
    literalOf: (key) => {
      const found = readParam(key);
      return found?.kind === 'literal' ? found.value : undefined;
    },
  };
}
