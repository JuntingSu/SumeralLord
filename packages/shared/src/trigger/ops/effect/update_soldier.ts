// 更新兵（§7.1）：patch 至少一项非 unchanged，由实例校验保证。
import type { EffectDef } from '../../model.js';
import { asBool, asInt, isNeutralOwner } from '../helpers.js';
import { display, p, patchParam, patchSegment, param, text } from '../spec-helpers.js';

export const updateSoldier: EffectDef = {
  op: 'update_soldier',
  family: 'effect',
  allowedIn: ['map', 'terrain'],
  params: [
    param('tile', ['tile'], { label: '地块' }),
    patchParam('strength', ['int'], { label: '兵力' }),
    patchParam('owner', ['seat'], { label: '归属' }),
    patchParam('movement', ['bool'], { label: '可移动' }),
  ],
  provides: { unit: true },
  display: display('更新兵', [
    text('更新地块 '),
    p('tile'),
    text(' 的兵：'),
    patchSegment(['strength', 'owner', 'movement'], 'strength'),
  ]),
  validateSemantic({ values }) {
    const unchanged = (key: string) => {
      const value = values[key];
      return !value || (value.kind === 'modifier' && value.modifier === 'unchanged');
    };
    if (unchanged('strength') && unchanged('owner') && unchanged('movement')) {
      return {
        errors: [
          {
            code: 'trigger.update_soldier_no_change',
            message: '至少需要修改一项兵力/归属/移动力',
            severity: 'error',
            source: 'semantic',
          },
        ],
      };
    }
    return {};
  },
  execute(ctx, params) {
    const tileIndex = asInt(params.tile);
    if (tileIndex === null) return;
    const tile = ctx.state.tiles[tileIndex];
    const before = tile?.soldier;
    if (!tile || !before) return;

    const patch: { strength?: number; owner?: number; hasMovement?: boolean } = {};
    const strength = asInt(params.strength);
    if (strength !== null) patch.strength = strength;
    const owner = asInt(params.owner);
    if (owner !== null) patch.owner = owner;
    const movement = asBool(params.movement);
    if (movement !== null) patch.hasMovement = movement;
    if (Object.keys(patch).length === 0) return;

    ctx.updateSoldier(tileIndex, patch);
    if (
      owner !== null &&
      owner !== before.owner &&
      ctx.terrain.isStronghold(tile.terrain) &&
      !isNeutralOwner(before.owner)
    ) {
      ctx.clearForce(before.owner, { checkStronghold: true, reason: 'no_stronghold' });
    }
  },
};

export default updateSoldier;
