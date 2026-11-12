// 声明变量（§7.1）：var_id 可复用或新建。
import type { EffectDef } from '../../model.js';
import { asInt, asString } from '../helpers.js';
import { display, p, param, text } from '../spec-helpers.js';

export const declareVar: EffectDef = {
  op: 'declare',
  family: 'effect',
  allowedIn: ['map', 'terrain'],
  params: [
    param('var_id', ['varId'], { label: '变量 id', domainPolicy: 'existingOrNew' }),
    param('init', ['int'], { label: '初值' }),
  ],
  provides: { unit: true },
  display: display('声明变量', [
    text('声明变量 '),
    p('var_id'),
    text('，初值 '),
    p('init'),
  ]),
  execute(ctx, params) {
    const varId = asString(params.var_id);
    if (varId === null) return;
    ctx.declareVar(varId, asInt(params.init) ?? 0);
  },
};

export default declareVar;
