// 状态断言（§6.5）：path + args + cmp + value；列表投影由 gamestate 字段的可量化维度自动决定。
import type { ConditionDef } from '../../model.js';
import { display, group, notImplementedEvaluate, p, param, text } from '../spec-helpers.js';

export const stateAssert: ConditionDef = {
  op: 'state_assert',
  family: 'condition',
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
    param('cmp', ['compare'], {
      label: '比较',
      domain: { kind: 'byPathType', key: 'path' },
    }),
    {
      key: 'value',
      label: '预期值',
      type: { kind: 'dynamic', type: { kind: 'pathType', key: 'path' } },
      // cmp=changed 只比较前后态，不需要预期值。
      activeWhen: { not: { eq: { param: 'cmp', value: 'changed' } } },
    },
  ],
  provides: { bool: true },
  display: display('状态断言', [
    text('状态 '),
    p('path'),
    text(' '),
    group([p('cmp'), text(' '), p('value')]),
  ]),
  evaluate: notImplementedEvaluate('state_assert'),
};

export default stateAssert;
