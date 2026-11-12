// 行动顺序中的下一个存活势力（§5.5）。
import type { ValueDef } from '../../model.js';
import { display, text } from '../spec-helpers.js';

export const nextAfterPlayer: ValueDef = {
  op: 'next_after_player',
  family: 'value',
  allowedIn: ['map'],
  params: [],
  provides: { value: { kind: 'const', type: 'seat' } },
  display: display('下一个势力', [text('行动顺序中的下一个存活势力')]),
  resolve(ctx) {
    const state = ctx.state;
    const player = state.controlledSeat ?? state.currentSeat;
    const alive = new Set(state.forces.filter((force) => force.exists && force.alive).map((force) => force.seat));
    const order = state.turnOrder.filter((seat) => alive.has(seat));
    if (order.length <= 1) return { ok: false };

    const index = order.indexOf(player);
    if (index < 0) {
      const fallback = order.find((seat) => seat !== player);
      return fallback === undefined ? { ok: false } : { ok: true, value: fallback };
    }
    for (let step = 1; step < order.length; step += 1) {
      const seat = order[(index + step) % order.length];
      if (seat !== player) return { ok: true, value: seat };
    }
    return { ok: false };
  },
};

export default nextAfterPlayer;
