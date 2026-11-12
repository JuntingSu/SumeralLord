// 效果分支（§7.1）：test 是 bool 值参数；分支在框架展开。
import type { EffectDef } from '../../model.js';
import { display, notImplementedExecute, p, param, slot, text } from '../spec-helpers.js';

export const ifEffect: EffectDef = {
  op: 'if',
  family: 'effect',
  allowedIn: ['map'],
  params: [param('test', ['bool'], { label: '条件' })],
  slots: [
    { name: 'then', label: '则', slotKind: 'effect', cardinality: 'list' },
    { name: 'else', label: '否则', slotKind: 'effect', cardinality: 'list', optional: true },
  ],
  provides: { unit: true },
  display: display('如果', [text('如果 '), p('test'), text('，'), slot('then'), text('，否则 '), slot('else')]),
  execute: notImplementedExecute('if'),
};

export default ifEffect;
