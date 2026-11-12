// not：逻辑非（§6.1）。
import type { ConditionDef } from '../../model.js';
import { display, notImplementedEvaluate, slot, text } from '../spec-helpers.js';

export const notCondition: ConditionDef = {
  op: 'not',
  family: 'condition',
  allowedIn: ['map', 'terrain'],
  params: [],
  slots: [{ name: 'item', label: '条件', slotKind: 'condition', cardinality: 'single' }],
  provides: { bool: true },
  display: display('不满足', [text('不满足：'), slot('item')]),
  evaluate: notImplementedEvaluate('not'),
};

export default notCondition;
