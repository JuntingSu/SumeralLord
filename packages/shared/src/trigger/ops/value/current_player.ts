// 当前玩家控制势力（§5.5）：地图触发器专用。
import type { ValueDef } from '../../model.js';

export const currentPlayer: ValueDef = {
  op: 'current_player',
  family: 'value',
  allowedIn: ['map'],
  params: [],
  provides: { value: { kind: 'const', type: 'seat' } },
  display: { label: '当前玩家', template: [{ kind: 'text', text: '当前玩家' }] },
  resolve(ctx) {
    const seat = ctx.state.controlledSeat ?? ctx.state.currentSeat;
    return seat > 0 ? { ok: true, value: seat } : { ok: false };
  },
};

export default currentPlayer;
