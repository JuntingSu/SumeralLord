// and：全部满足（§6.1）。list 投影由框架按 &D12 处理。
import type { ConditionDef } from '../../model.js';
import { display, notImplementedEvaluate, slot, text } from '../spec-helpers.js';

export const andCondition: ConditionDef = {
  op: 'and',
  family: 'condition',
  allowedIn: ['map', 'terrain'],
  params: [],
  slots: [{ name: 'items', label: '条件', slotKind: 'condition', cardinality: 'list' }],
  provides: { bool: true },
  display: display('全部满足', [text('全部满足：'), slot('items')]),
  evaluate: notImplementedEvaluate('and'),
};

export default andCondition;
