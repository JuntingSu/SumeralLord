// 改地形（§7.1）：连线/据点逻辑在 handler 内，host 只写地形与事件。
import type { EffectDef } from '../../model.js';
import { asInt, isNeutralOwner } from '../helpers.js';
import { display, p, param, text } from '../spec-helpers.js';

export const setTerrain: EffectDef = {
  op: 'set_terrain',
  family: 'effect',
  allowedIn: ['map'],
  params: [
    param('tile', ['tile'], { label: '地块' }),
    param('terrain', ['terrain'], { label: '地形' }),
  ],
  provides: { unit: true },
  display: display('改地形', [
    text('将地块 '),
    p('tile'),
    text(' 的地形改为 '),
    p('terrain'),
  ]),
  execute(ctx, params) {
    const tileIndex = asInt(params.tile);
    const terrain = asInt(params.terrain);
    if (tileIndex === null || terrain === null) return;
    const tile = ctx.state.tiles[tileIndex];
    if (!tile || tile.terrain === terrain) return;

    const wasStronghold = ctx.terrain.isStronghold(tile.terrain);
    if (ctx.terrain.isFullBreak(terrain) && tile.soldier) {
      ctx.despawn(tileIndex);
    }
    ctx.setTerrainTile(tileIndex, terrain);

    const soldier = ctx.state.tiles[tileIndex]?.soldier;
    if (soldier) {
      const connectivity = ctx.terrain.behaviorOf(terrain)?.connectivity;
      if (connectivity === 'FULL_LINK') {
        if (!soldier.isLinked) ctx.updateSoldier(tileIndex, { isLinked: true });
        else ctx.rejoin(tileIndex);
      } else if (connectivity === 'HALF') {
        if (soldier.isLinked) ctx.updateSoldier(tileIndex, { isLinked: false });
      } else if (connectivity === 'NORMAL' && soldier.isLinked) {
        ctx.rejoin(tileIndex);
      }
    }

    const remaining = ctx.state.tiles[tileIndex]?.soldier;
    if (
      wasStronghold &&
      !ctx.terrain.isStronghold(terrain) &&
      remaining &&
      !isNeutralOwner(remaining.owner)
    ) {
      ctx.clearForce(remaining.owner, { checkStronghold: true, reason: 'no_stronghold' });
    }
  },
};

export default setTerrain;
