// 势力消失（§6.2）：delta 中 alive 由 true 变 false。
import type { ConditionDef } from '../../model.js';
import { asInt, isAny } from '../helpers.js';
import { anyParam, display, p, text } from '../spec-helpers.js';

export const forceGone: ConditionDef = {
  op: 'force_gone',
  family: 'condition',
  allowedIn: ['map'],
  params: [anyParam('force', 'seat', { label: '势力' })],
  provides: { bool: true },
  listFrom: 'force',
  display: display('势力消失', [text('势力 '), p('force'), text(' 已消失')]),
  evaluate(ctx, params) {
    const delta = ctx.delta;
    if (!delta) return false;
    const requirement = params.force;
    if (!requirement) return false;

    if (isAny(requirement)) {
      return delta.forces.some((force) => force.before.alive && !force.after.alive);
    }
    const seat = asInt(requirement);
    if (seat === null) return false;
    const force = delta.forces.find((entry) => entry.seat === seat);
    return !!force && force.before.alive && !force.after.alive;
  },
};

export default forceGone;
