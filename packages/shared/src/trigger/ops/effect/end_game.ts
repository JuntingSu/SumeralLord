// 结束对局（§7.1）。
import type { EffectDef } from '../../model.js';
import { asInt } from '../helpers.js';
import { display, p, param, text } from '../spec-helpers.js';

export const endGame: EffectDef = {
  op: 'end_game',
  family: 'effect',
  allowedIn: ['map'],
  params: [param('winning_team', ['team'], { label: '获胜队伍' })],
  provides: { unit: true },
  display: display('结束对局', [text('队伍 '), p('winning_team'), text(' 获胜')]),
  execute(ctx, params) {
    const team = asInt(params.winning_team);
    if (team === null) return;
    ctx.endGame(team);
  },
};

export default endGame;
