// 行动顺序中的下一个存活势力（§5.5）。
import type { ValueDef } from '../../model.js';
import { display, notImplementedResolve, text } from '../spec-helpers.js';

export const nextAfterPlayer: ValueDef = {
  op: 'next_after_player',
  family: 'value',
  allowedIn: ['map'],
  params: [],
  provides: { value: { kind: 'const', type: 'seat' } },
  display: display('下一个势力', [text('行动顺序中的下一个存活势力')]),
  resolve: notImplementedResolve('next_after_player'),
};
