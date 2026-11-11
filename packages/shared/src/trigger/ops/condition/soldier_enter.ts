// 兵进入（§9.2）：地形规则内部条件，地图 JSON 校验拒绝。
import type { ConditionDef } from '../../model.js';
import { display, notImplementedEvaluate, p, param, text } from '../spec-helpers.js';

export const soldierEnter: ConditionDef = {
  op: 'soldier_enter',
  family: 'condition',
  allowedIn: ['terrain'],
  params: [param('tile', ['tile'], { label: '地块' })],
  provides: { bool: true },
  display: display('兵进入', [text('兵进入地块 '), p('tile')]),
  evaluate: notImplementedEvaluate('soldier_enter'),
};
