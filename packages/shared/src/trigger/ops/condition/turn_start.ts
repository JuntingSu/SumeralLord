// 回合开始叶子条件（§6.2）：只判定 TURN_START 转换，turn 支持 Any<int>。
import type { ConditionDef } from '../../model.js';
import { isAny } from '../helpers.js';

export const turnStart: ConditionDef = {
  op: 'turn_start',
  family: 'condition',
  allowedIn: ['map', 'terrain'],
  params: [
    {
      key: 'turn',
      label: '回合',
      type: { kind: 'static', accepted: ['int', 'Any<int>'], defaultType: 'int' },
    },
  ],
  provides: { bool: true },
  display: {
    label: '回合开始',
    template: [
      { kind: 'text', text: '回合 ' },
      { kind: 'param', key: 'turn' },
      { kind: 'text', text: ' 开始时' },
    ],
  },
  evaluate(ctx, params) {
    const transition = ctx.transition;
    if (!transition || transition.kind !== 'TURN_START') return false;
    const turn = params.turn;
    if (isAny(turn)) return true;
    return turn?.kind === 'value' && turn.value === transition.turn;
  },
};

export default turnStart;
