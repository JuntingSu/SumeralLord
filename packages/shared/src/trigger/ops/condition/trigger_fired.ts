// 触发器已触发（§6.2）：fired 集合由引擎在本次步骤内维护。
import type { ConditionDef } from '../../model.js';
import { asString, isAny } from '../helpers.js';
import { anyParam, display, p, text } from '../spec-helpers.js';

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
  evaluate(ctx, params) {
    const fired = ctx.fired;
    if (!fired) return false;
    if (isAny(params.trigger_id)) return fired.size > 0;
    const id = asString(params.trigger_id);
    return id !== null && fired.has(id);
  },
};

export default triggerFired;
