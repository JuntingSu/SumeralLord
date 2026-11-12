// 值引用（§5.7）：cid 只在同一 trigger 作用域解析；活引用。
import type { ValueDef } from '../../model.js';
import { display, notImplementedResolve, p, param, text } from '../spec-helpers.js';

export const refValue: ValueDef = {
  op: 'ref_value',
  family: 'value',
  allowedIn: ['map', 'terrain'],
  params: [
    param('cid', ['valueCid'], { label: '值引用', domainPolicy: 'existing' }),
  ],
  provides: { value: { kind: 'cid', key: 'cid' } },
  display: display('值引用', [text('引用 '), p('cid')]),
  resolve: notImplementedResolve('ref_value'),
};

export default refValue;
