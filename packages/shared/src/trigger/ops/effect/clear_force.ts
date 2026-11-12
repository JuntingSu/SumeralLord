// 清除势力（§7.1）。
import type { EffectDef } from '../../model.js';
import { asInt } from '../helpers.js';
import { display, p, param, text } from '../spec-helpers.js';

export const clearForce: EffectDef = {
  op: 'clear_force',
  family: 'effect',
  allowedIn: ['map', 'terrain'],
  params: [param('force', ['seat'], { label: '势力' })],
  provides: { unit: true },
  display: display('清除势力', [text('清除势力 '), p('force')]),
  execute(ctx, params) {
    const seat = asInt(params.force);
    if (seat === null) return;
    if (!ctx.state.forces.some((force) => force.seat === seat)) return;
    ctx.clearForce(seat, { checkStronghold: false, reason: 'trigger' });
  },
};

export default clearForce;
