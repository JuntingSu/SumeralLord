// 修改变量（§7.1）：var_id 必须已声明；除法向下取整。
import type { EffectDef } from '../../model.js';
import { asInt, asString } from '../helpers.js';
import { display, p, param, text } from '../spec-helpers.js';

export const changeVar: EffectDef = {
  op: 'change',
  family: 'effect',
  allowedIn: ['map', 'terrain'],
  params: [
    param('var_id', ['varId'], { label: '变量 id', domainPolicy: 'existing' }),
    param('operator', ['operator'], { label: '运算符' }),
    param('param', ['int'], { label: '数值' }),
  ],
  provides: { unit: true },
  display: display('修改变量', [
    text('变量 '),
    p('var_id'),
    text(' '),
    p('operator'),
    text(' '),
    p('param'),
  ]),
  execute(ctx, params) {
    const varId = asString(params.var_id);
    const operator = asString(params.operator);
    const value = asInt(params.param);
    if (varId === null || operator === null || value === null) return;
    ctx.changeVar(varId, operator, value);
  },
};

export default changeVar;
