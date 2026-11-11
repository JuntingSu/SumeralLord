// 触发器已触发（§6.2）：existing 域，排除自引用。
import type { ConditionDef } from '../../model.js';
import { anyParam, display, notImplementedEvaluate, p, text } from '../spec-helpers.js';

export const triggerFired: ConditionDef = {
  op: 'trigger_fired',
  family: 'condition',
  allowedIn: ['map'],
  params: [
    anyParam('trigger_id', 'triggerId', {
      label: '触发器',
      domainPolicy: 'existing',
    }),
  ],
  provides: { bool: true },
  listFrom: 'trigger_id',
  display: display('触发器已触发', [text('触发器 '), p('trigger_id'), text(' 已触发')]),
  evaluate: notImplementedEvaluate('trigger_fired'),
};
