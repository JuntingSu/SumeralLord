// 插入加点意图（§7.1）。
import type { EffectDef } from '../../model.js';
import { display, notImplementedExecute, p, param, text } from '../spec-helpers.js';

export const insertAddPointIntent: EffectDef = {
  op: 'insert_add_point_intent',
  family: 'effect',
  allowedIn: ['map'],
  params: [
    param('force', ['seat'], { label: '势力' }),
    param('coordinate', ['tile'], { label: '地块' }),
    param('amount', ['int'], { label: '点数' }),
  ],
  provides: { unit: true },
  display: display('插入加点意图', [
    text('为势力 '),
    p('force'),
    text(' 在地块 '),
    p('coordinate'),
    text(' 加点 '),
    p('amount'),
  ]),
  execute: notImplementedExecute('insert_add_point_intent'),
};
