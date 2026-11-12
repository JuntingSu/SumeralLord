// 条件值（§5.3）：内联条件作为 bool / List<T> 值；cid 引用走 ref_value。
import type { ValueDef } from '../../model.js';
import { display, notImplementedResolve, slot, text } from '../spec-helpers.js';

export const conditionValue: ValueDef = {
  op: 'condition_value',
  family: 'value',
  allowedIn: ['map', 'terrain'],
  params: [],
  slots: [{ name: 'condition', label: '条件', slotKind: 'condition', cardinality: 'single' }],
  provides: { value: { kind: 'const', type: 'bool' } },
  display: display('条件值', [text('条件：'), slot('condition')]),
  resolve: notImplementedResolve('condition_value'),
};

export default conditionValue;
