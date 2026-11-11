// 移除兵（§7.1）。
import type { EffectDef } from '../../model.js';
import { display, notImplementedExecute, p, param, text } from '../spec-helpers.js';

export const removeSoldier: EffectDef = {
  op: 'remove_soldier',
  family: 'effect',
  allowedIn: ['map', 'terrain'],
  params: [param('tile', ['tile'], { label: '地块' })],
  provides: { unit: true },
  display: display('移除兵', [text('移除地块 '), p('tile'), text(' 的兵')]),
  execute: notImplementedExecute('remove_soldier'),
};
