// 状态值（§5.2）：path + args；provides 由 pathType 推导。
import type { ValueDef } from '../../model.js';
import { display, notImplementedResolve, p, param, text } from '../spec-helpers.js';

export const stateValue: ValueDef = {
  op: 'state_value',
  family: 'value',
  allowedIn: ['map', 'terrain'],
  params: [
    param('path', ['statePath'], { label: '状态路径' }),
    {
      key: 'args',
      label: '路径参数',
      type: { kind: 'dynamic', type: { kind: 'const', type: 'unit' } },
      dynamicGroup: 'pathArgs',
      listable: false,
      literalAllowed: false,
    },
    param('at', ['stateAt'], { label: '取值时点' }),
  ],
  provides: { value: { kind: 'pathType', key: 'path' } },
  display: display('状态值', [text('状态 '), p('path'), text('（'), p('at'), text('）')]),
  resolve: notImplementedResolve('state_value'),
};

export default stateValue;
