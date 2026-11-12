// 移除兵（§7.1）。
import type { EffectDef } from '../../model.js';
import { asInt } from '../helpers.js';
import { display, p, param, text } from '../spec-helpers.js';

export const removeSoldier: EffectDef = {
  op: 'remove_soldier',
  family: 'effect',
  allowedIn: ['map', 'terrain'],
  params: [param('tile', ['tile'], { label: '地块' })],
  provides: { unit: true },
  display: display('移除兵', [text('移除地块 '), p('tile'), text(' 的兵')]),
  execute(ctx, params) {
    const tileIndex = asInt(params.tile);
    if (tileIndex === null) return;
    if (!ctx.state.tiles[tileIndex]) return;
    ctx.despawn(tileIndex);
  },
};

export default removeSoldier;
