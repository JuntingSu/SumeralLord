// 单地块迷雾（§7.1）。
import type { EffectDef } from '../../model.js';
import { asInt, asString } from '../helpers.js';
import { display, p, param, text } from '../spec-helpers.js';

const MODES = new Set(['fog', 'open', 'global', 'flip']);

export const setTileFog: EffectDef = {
  op: 'set_tile_fog',
  family: 'effect',
  allowedIn: ['map', 'terrain'],
  params: [
    param('tile', ['tile'], { label: '地块' }),
    param('mode', ['fogMode'], { label: '迷雾模式' }),
  ],
  provides: { unit: true },
  display: display('设置地块迷雾', [
    text('将地块 '),
    p('tile'),
    text(' 的迷雾设为 '),
    p('mode'),
  ]),
  execute(ctx, params) {
    const tileIndex = asInt(params.tile);
    const mode = asString(params.mode);
    if (tileIndex === null || mode === null || !MODES.has(mode)) return;
    if (!ctx.state.tiles[tileIndex]) return;
    ctx.setTileFog(tileIndex, mode as 'fog' | 'open' | 'global' | 'flip');
  },
};

export default setTileFog;
