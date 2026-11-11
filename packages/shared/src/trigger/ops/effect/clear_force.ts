// 清除势力（§7.1）。
import type { EffectDef } from '../../model.js';
import { display, notImplementedExecute, p, param, text } from '../spec-helpers.js';

export const clearForce: EffectDef = {
  op: 'clear_force',
  family: 'effect',
  allowedIn: ['map', 'terrain'],
  params: [param('force', ['seat'], { label: '势力' })],
  provides: { unit: true },
  display: display('清除势力', [text('清除势力 '), p('force')]),
  execute: notImplementedExecute('clear_force'),
};
