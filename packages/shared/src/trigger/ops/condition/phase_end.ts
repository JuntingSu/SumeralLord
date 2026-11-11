// 阶段结束（§6.2）。
import type { ConditionDef } from '../../model.js';
import { anyParam, display, notImplementedEvaluate, p, text } from '../spec-helpers.js';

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
  evaluate: notImplementedEvaluate('phase_end'),
};
