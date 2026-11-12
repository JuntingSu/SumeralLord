// if：条件分支（§6.1）。test 是 bool 值参数，else 可省略。
import type { ConditionDef } from '../../model.js';
import { display, notImplementedEvaluate, p, param, slot, text } from '../spec-helpers.js';

export const ifCondition: ConditionDef = {
  op: 'if',
  family: 'condition',
  allowedIn: ['map'],
  params: [param('test', ['bool'], { label: '条件' })],
  slots: [
    { name: 'then', label: '则', slotKind: 'condition', cardinality: 'single' },
    { name: 'else', label: '否则', slotKind: 'condition', cardinality: 'single', optional: true },
  ],
  provides: { bool: true },
  display: display('如果', [text('如果 '), p('test'), text('，'), slot('then'), text('，否则 '), slot('else')]),
  evaluate: notImplementedEvaluate('if'),
};

export default ifCondition;
