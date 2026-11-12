// 生成兵（§7.1）：链接固定断兵，计次取地形默认反击次数，禁止脚本修改。
import type { EffectDef } from '../../model.js';
import { asBool, asInt } from '../helpers.js';

export const spawnSoldier: EffectDef = {
  op: 'spawn_soldier',
  family: 'effect',
  allowedIn: ['map', 'terrain'],
  params: [
    {
      key: 'tile',
      label: '地块',
      type: { kind: 'static', accepted: ['tile'] },
    },
    {
      key: 'force',
      label: '势力',
      type: { kind: 'static', accepted: ['seat'] },
    },
    {
      key: 'strength',
      label: '兵力',
      type: { kind: 'static', accepted: ['int'] },
      default: { kind: 'value', value: 1 },
    },
    {
      key: 'movement',
      label: '可移动',
      type: { kind: 'static', accepted: ['bool'] },
      default: { kind: 'value', value: false },
    },
  ],
  provides: { unit: true },
  display: {
    label: '生成兵',
    template: [
      { kind: 'text', text: '在地块 ' },
      { kind: 'param', key: 'tile' },
      { kind: 'text', text: ' 为势力 ' },
      { kind: 'param', key: 'force' },
      { kind: 'text', text: ' 生成 ' },
      { kind: 'param', key: 'strength' },
      { kind: 'text', text: ' 兵力，移动力 ' },
      { kind: 'param', key: 'movement' },
    ],
  },
  validateSemantic({ values }) {
    const strength = values.strength;
    if (strength?.kind === 'value' && typeof strength.value === 'number' && strength.value < 1) {
      return {
        errors: [
          {
            code: 'trigger.spawn_strength_min',
            message: '兵力必须 ≥ 1',
            path: 'strength',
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
    const force = asInt(params.force);
    if (tileIndex === null || force === null) return;

    const tile = ctx.state.tiles[tileIndex];
    if (!tile) return;

    const strength = asInt(params.strength) ?? 1;
    const movement = asBool(params.movement) ?? false;

    ctx.spawn(tileIndex, {
      owner: force,
      strength,
      isLinked: false,
      hasMovement: movement,
      counter: ctx.terrain.counterOf(tile.terrain),
    });
  },
};

export default spawnSoldier;
