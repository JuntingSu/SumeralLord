// 阶段开始（§6.2）：transition gate，不产 list。
import type { ConditionDef } from '../../model.js';
import { anyParam, display, notImplementedEvaluate, p, text } from '../spec-helpers.js';

export const phaseStart: ConditionDef = {
  op: 'phase_start',
  family: 'condition',
  allowedIn: ['map', 'terrain'],
  params: [
    anyParam('force', 'seat', { label: '势力' }),
    anyParam('phase', 'phase', { label: '阶段' }),
    anyParam('turn', 'int', { label: '回合' }),
  ],
  provides: { bool: true },
  display: display('阶段开始', [
    text('势力 '),
    p('force'),
    text(' 的阶段 '),
    p('phase'),
    text(' 开始（回合 '),
    p('turn'),
    text('）'),
  ]),
  evaluate: notImplementedEvaluate('phase_start'),
};
