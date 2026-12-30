// 列表值（§5.4）：元素必须同 U；空列表 U 由槽位类型确定。
import type { ValueDef } from '../../model.js';
import { listOf } from '../../types/catalog.js';
import { display, listSegment, notImplementedResolve, text } from '../spec-helpers.js';

const ITEM_TYPES = [
  'int',
  'string',
  'bool',
  'tile',
  'seat',
  'owner',
  'team',
  'flag',
  'terrain',
  'difficulty',
  'phase',
  'triggerId',
  'textId',
  'varId',
  'position',
  'fogMode',
  'operator',
  'compare',
  'intentType',
  'stateAt',
];

export const listValue: ValueDef = {
  op: 'list_value',
  family: 'value',
  allowedIn: ['map', 'terrain'],
  params: [
    {
      key: 'items',
      label: '元素',
      // 参数本身就是列表：编辑器据类型选到列表控件，元素类型即 U（下拉里选）。
      type: { kind: 'static', accepted: ITEM_TYPES.map((type) => listOf(type)), defaultType: 'List<int>' },
      default: { kind: 'value', value: [] },
    },
  ],
  provides: { value: { kind: 'param', key: 'items' } },
  display: display('列表值', [text('列表：'), listSegment('items', { emptyText: '空' })]),
  resolve: notImplementedResolve('list_value'),
};

export default listValue;
