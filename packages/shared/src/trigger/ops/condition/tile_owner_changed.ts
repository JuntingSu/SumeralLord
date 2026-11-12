// 地块归属变化（§6.2）：读取 delta 中的地块归属增量。
import type { ConditionDef, ResolvedParam } from '../../model.js';
import { asInt, isAny } from '../helpers.js';
import { anyParam, display, p, text } from '../spec-helpers.js';

function ownerOf(soldier: { owner: number } | null): number | null {
  return soldier ? soldier.owner : null;
}

function ownerMatches(requirement: ResolvedParam | undefined, owner: number | null): boolean {
  if (!requirement) return false;
  if (isAny(requirement)) return true;
  if (requirement.kind !== 'value') return false;
  if (requirement.value === null) return owner === null || owner === 0 || owner === 255;
  return typeof requirement.value === 'number' && requirement.value === owner;
}

export const tileOwnerChanged: ConditionDef = {
  op: 'tile_owner_changed',
  family: 'condition',
  allowedIn: ['map'],
  params: [
    anyParam('tile', 'tile', { label: '地块' }),
    anyParam('from', 'owner', { label: '原归属' }),
    anyParam('to', 'owner', { label: '新归属' }),
  ],
  provides: { bool: true },
  listFrom: 'tile',
  display: display('地块归属变化', [
    text('地块 '),
    p('tile'),
    text(' 的归属从 '),
    p('from'),
    text(' 变为 '),
    p('to'),
  ]),
  evaluate(ctx, params) {
    const delta = ctx.delta;
    if (!delta) return false;
    const from = params.from;
    const to = params.to;
    if (!from || !to) return false;

    const matches = (tile: (typeof delta.tiles)[number]): boolean => {
      const before = ownerOf(tile.before.soldier);
      const after = ownerOf(tile.after.soldier);
      if (before === after) return false;
      return ownerMatches(from, before) && ownerMatches(to, after);
    };

    if (isAny(params.tile)) return delta.tiles.some(matches);
    const index = asInt(params.tile);
    if (index === null) return false;
    const tile = delta.tiles.find((entry) => entry.index === index);
    return tile ? matches(tile) : false;
  },
};

export default tileOwnerChanged;
