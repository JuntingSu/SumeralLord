// 插入移动意图（§7.1）。
import type { EffectDef } from '../../model.js';
import { asInt } from '../helpers.js';
import { display, p, param, text } from '../spec-helpers.js';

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
  execute(ctx, params) {
    const force = asInt(params.force);
    const from = asInt(params.from);
    const to = asInt(params.to);
    if (force === null || from === null || to === null) return;
    ctx.runInsertedIntent({ kind: 'move', force, from, to });
  },
};

export default insertMoveIntent;
