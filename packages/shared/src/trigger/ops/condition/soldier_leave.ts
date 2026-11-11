// 兵离开（§9.2）：地形规则内部条件。
import type { ConditionDef } from '../../model.js';
import { display, notImplementedEvaluate, p, param, text } from '../spec-helpers.js';

export const soldierLeave: ConditionDef = {
  op: 'soldier_leave',
  family: 'condition',
  allowedIn: ['terrain'],
  params: [param('tile', ['tile'], { label: '地块' })],
  provides: { bool: true },
  display: display('兵离开', [text('兵离开地块 '), p('tile')]),
  evaluate: notImplementedEvaluate('soldier_leave'),
};
