// 变量值（§5.2）：变量目前是 int。
import type { ValueDef } from '../../model.js';
import { display, notImplementedResolve, p, param, text } from '../spec-helpers.js';

export const variableValue: ValueDef = {
  op: 'variable_value',
  family: 'value',
  allowedIn: ['map', 'terrain'],
  params: [param('var_id', ['varId'], { label: '变量', domainPolicy: 'existing' })],
  provides: { value: { kind: 'const', type: 'int' } },
  display: display('变量值', [text('变量 '), p('var_id')]),
  resolve: notImplementedResolve('variable_value'),
};
