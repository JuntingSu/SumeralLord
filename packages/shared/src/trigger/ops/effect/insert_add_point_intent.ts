// 插入加点意图（§7.1）。
import type { EffectDef } from '../../model.js';
import { asInt } from '../helpers.js';
import { display, p, param, text } from '../spec-helpers.js';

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
  execute(ctx, params) {
    const force = asInt(params.force);
    const coordinate = asInt(params.coordinate);
    const amount = asInt(params.amount);
    if (force === null || coordinate === null || amount === null) return;
    ctx.runInsertedIntent({ kind: 'add_point', force, coordinate, amount });
  },
};

export default insertAddPointIntent;
