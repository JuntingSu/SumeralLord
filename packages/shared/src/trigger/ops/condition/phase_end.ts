// 阶段结束（§6.2）。
import type { ConditionDef } from '../../model.js';
import { asInt, asString, isAny } from '../helpers.js';
import { anyParam, display, p, text } from '../spec-helpers.js';

export const phaseEnd: ConditionDef = {
  op: 'phase_end',
  family: 'condition',
  allowedIn: ['map', 'terrain'],
  params: [
    anyParam('force', 'seat', { label: '势力' }),
    anyParam('phase', 'phase', { label: '阶段' }),
    anyParam('turn', 'int', { label: '回合' }),
  ],
  provides: { bool: true },
  display: display('阶段结束', [
    text('势力 '),
    p('force'),
    text(' 的阶段 '),
    p('phase'),
    text(' 结束（回合 '),
    p('turn'),
    text('）'),
  ]),
  evaluate(ctx, params) {
    const transition = ctx.transition;
    if (!transition || transition.kind !== 'PHASE_END') return false;

    if (!isAny(params.force)) {
      const seat = asInt(params.force);
      if (seat === null || transition.seat !== seat) return false;
    }
    if (!isAny(params.phase)) {
      const phase = asString(params.phase);
      if (phase === null || transition.phase !== phase) return false;
    }
    if (!isAny(params.turn)) {
      const turn = asInt(params.turn);
      if (turn === null || transition.turn !== turn) return false;
    }
    return true;
  },
};

export default phaseEnd;
