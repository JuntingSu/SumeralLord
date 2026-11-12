// 兵进入（§9.2）：新兵出现或归属变化。
import type { ConditionDef } from '../../model.js';
import { asInt, isAny } from '../helpers.js';
import { display, p, param, text } from '../spec-helpers.js';

export const soldierEnter: ConditionDef = {
  op: 'soldier_enter',
  family: 'condition',
  allowedIn: ['terrain'],
  params: [param('tile', ['tile'], { label: '地块' })],
  provides: { bool: true },
  display: display('兵进入', [text('兵进入地块 '), p('tile')]),
  evaluate(ctx, params) {
    const delta = ctx.delta;
    if (!delta) return false;
    const matches = (tile: (typeof delta.tiles)[number]): boolean => {
      const before = tile.before.soldier;
      const after = tile.after.soldier;
      const ownerChanged = !!before && !!after && before.owner !== after.owner;
      return (!!after && !before) || ownerChanged;
    };
    if (isAny(params.tile)) return delta.tiles.some(matches);
    const index = asInt(params.tile);
    if (index === null) return false;
    const tile = delta.tiles.find((entry) => entry.index === index);
    return tile ? matches(tile) : false;
  },
};

export default soldierEnter;
