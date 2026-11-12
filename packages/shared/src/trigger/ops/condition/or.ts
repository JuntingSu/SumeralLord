// or：任一满足（§6.1）。
import type { ConditionDef } from '../../model.js';
import { display, notImplementedEvaluate, slot, text } from '../spec-helpers.js';

export const orCondition: ConditionDef = {
  op: 'or',
  family: 'condition',
  allowedIn: ['map', 'terrain'],
  params: [],
  slots: [{ name: 'items', label: '条件', slotKind: 'condition', cardinality: 'list' }],
  provides: { bool: true },
  display: display('任一满足', [text('任一满足：'), slot('items')]),
  evaluate: notImplementedEvaluate('or'),
};

export default orCondition;
