// 变量值（§5.2）：变量目前是 int。
import type { ValueDef } from '../../model.js';
import { asString } from '../helpers.js';
import { display, p, param, text } from '../spec-helpers.js';

export const variableValue: ValueDef = {
  op: 'variable_value',
  family: 'value',
  allowedIn: ['map', 'terrain'],
  params: [param('var_id', ['varId'], { label: '变量', domainPolicy: 'existing' })],
  provides: { value: { kind: 'const', type: 'int' } },
  display: display('变量值', [text('变量 '), p('var_id')]),
  resolve(ctx, params) {
    const varId = asString(params.var_id);
    if (!varId) return { ok: false };
    const value = ctx.state.triggerRuntime?.numberVars?.[varId];
    return typeof value === 'number' ? { ok: true, value } : { ok: false };
  },
};

export default variableValue;
