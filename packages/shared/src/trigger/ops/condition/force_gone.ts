// 势力消失（§6.2）。
import type { ConditionDef } from '../../model.js';
import { anyParam, display, notImplementedEvaluate, p, text } from '../spec-helpers.js';

export const forceGone: ConditionDef = {
  op: 'force_gone',
  family: 'condition',
  allowedIn: ['map'],
  params: [anyParam('force', 'seat', { label: '势力' })],
  provides: { bool: true },
  listFrom: 'force',
  display: display('势力消失', [text('势力 '), p('force'), text(' 已消失')]),
  evaluate: notImplementedEvaluate('force_gone'),
};
