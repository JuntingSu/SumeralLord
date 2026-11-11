// 插入移动意图（§7.1）。
import type { EffectDef } from '../../model.js';
import { display, notImplementedExecute, p, param, text } from '../spec-helpers.js';

export const insertMoveIntent: EffectDef = {
  op: 'insert_move_intent',
  family: 'effect',
  allowedIn: ['map'],
  params: [
    param('force', ['seat'], { label: '势力' }),
    param('from', ['tile'], { label: '起点' }),
    param('to', ['tile'], { label: '终点' }),
  ],
  provides: { unit: true },
  display: display('插入移动意图', [
    text('以势力 '),
    p('force'),
    text(' 从 '),
    p('from'),
    text(' 移动到 '),
    p('to'),
  ]),
  execute: notImplementedExecute('insert_move_intent'),
};
