// P7 地形运行时：地形 v4 规则按实例本格编译，相对偏移经 relative_tile 解析为绝对地块。
import { describe, expect, it } from 'vitest';
import type { TerrainRuntimeDef, TriggerDefV4 } from '../src/index.js';
import { applyIntent, compileTrigger, initState, standardReachOffsets, validateTerrainRulesV4 } from '../src/index.js';
import { makeMap } from './helpers.js';

const SLOT = 64;

function terrainDef(rules: TriggerDefV4[]): TerrainRuntimeDef {
  return {
    slot: SLOT,
    asset_id: 't_aaaaaaaa',
    version: 1,
    name: '测试地形',
    author: 'test',
    logic: {
      schema_version: 2,
      connectivity: 'NORMAL',
      is_stronghold: false,
      counter: 1,
      inactivity: { enter: null, contact: null },
      like: null,
      reach_in: standardReachOffsets(),
      reach_out: standardReachOffsets(),
      style: { color: '#888888', transparent: false },
      rule_schema_version: 4,
      rules,
    },
    textureUrl: null,
    previewUrl: null,
  } as unknown as TerrainRuntimeDef;
}

function initWith(
  rules: TriggerDefV4[],
  tiles: Record<number, [number, number, number]>,
  rows = 3,
  columns = 3,
) {
  const map = makeMap({ rows, columns, tiles });
  return initState({
    map: { ...map, terrain_defs: [terrainDef(rules)] },
    seatAssignments: [
      { seat: 1, playerId: 1, isAI: false },
      { seat: 2, playerId: null, isAI: true },
    ],
    seed: 'terrain',
    timeSettings: { stepTime: 0, gameTime: 0, additionalTime: 0 },
    triggerMode: true,
    controlledSeat: 1,
    humanPlayerId: 1,
  });
}

/** CP3：地图只带 terrain_refs，terrain_defs 由解析结果注入。 */
function initWithRefs(rules: TriggerDefV4[], tiles: Record<number, [number, number, number]>) {
  const map = makeMap({ rows: 3, columns: 3, tiles });
  return initState({
    map: {
      ...map,
      terrain_refs: [{ slot: SLOT, asset_id: 't_aaaaaaaa', version: 1 }],
      terrain_defs: [terrainDef(rules)],
    },
    seatAssignments: [
      { seat: 1, playerId: 1, isAI: false },
      { seat: 2, playerId: null, isAI: true },
    ],
    seed: 'terrain-refs',
    timeSettings: { stepTime: 0, gameTime: 0, additionalTime: 0 },
    triggerMode: true,
    controlledSeat: 1,
    humanPlayerId: 1,
  });
}

function moveIntent(from: number, to: number) {
  return {
    actor: { kind: 'PLAYER' as const, seat: 1 },
    intent: { intentType: 'MOVE' as const, from, to },
  };
}

/** 地形规则里的 tile 参数：当前坐标 + 轴向偏移。 */
function atSelfOffset(q: number, r: number) {
  return {
    kind: 'value' as const,
    node: {
      op: 'relative_tile',
      params: {
        anchor: { kind: 'value' as const, node: { op: 'self_tile', params: {} } },
        dqr: { kind: 'literal' as const, type: 'relativeTile' as const, value: { q, r } },
      },
    },
  };
}

describe('地形 v4 规则', () => {
  it('当前坐标 + 相对偏移更新自身与相邻地块', () => {
    const { state, chain } = initWith(
      [
        {
          id: 'boost',
          when: {
            op: 'turn_start',
            params: { turn: { kind: 'literal', type: 'int', value: 1 } },
          },
          effects: [
            {
              op: 'update_soldier',
              params: {
                tile: atSelfOffset(0, 0),
                patch: {
                  kind: 'patch',
                  fields: {
                    strength: { kind: 'literal', value: 5 },
                    owner: { kind: 'modifier', modifier: 'unchanged' },
                    movement: { kind: 'modifier', modifier: 'unchanged' },
                  },
                },
              },
            },
            {
              op: 'spawn_soldier',
              params: {
                tile: atSelfOffset(1, 0),
                force: { kind: 'literal', value: 1 },
                strength: { kind: 'literal', value: 2 },
                movement: { kind: 'literal', value: false },
              },
            },
          ],
        },
      ],
      { 3: [SLOT, 1, 1] },
    );

    expect(chain).toContainEqual({
      level: 5,
      kind: 'TRIGGER_FIRE',
      triggerId: `terrain:${SLOT}:3:boost`,
    });
    expect(state.tiles[3].soldier?.strength).toBe(5);
    expect(state.tiles[4].soldier).toMatchObject({ owner: 1, strength: 2 });
  });

  it('soldier_enter 在兵进入地形格时触发', () => {
    const { state } = initWith(
      [
        {
          id: 'enter',
          when: { op: 'soldier_enter', params: { tile: atSelfOffset(0, 0) } },
          effects: [
            {
              op: 'update_soldier',
              params: {
                tile: atSelfOffset(0, 0),
                patch: {
                  kind: 'patch',
                  fields: {
                    strength: { kind: 'literal', value: 9 },
                    owner: { kind: 'modifier', modifier: 'unchanged' },
                    movement: { kind: 'modifier', modifier: 'unchanged' },
                  },
                },
              },
            },
          ],
        },
      ],
      { 3: [SLOT, 1, 0], 4: [0, 1, 1] },
    );

    const result = applyIntent(state, moveIntent(4, 3));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.chain).toContainEqual({ level: 5, kind: 'TRIGGER_FIRE', triggerId: `terrain:${SLOT}:3:enter` });
    expect(result.state.tiles[3].soldier?.strength).toBe(9);
  });

  it('soldier_leave 在兵离开地形格时触发', () => {
    const { state } = initWith(
      [
        {
          id: 'leave',
          when: { op: 'soldier_leave', params: { tile: atSelfOffset(0, 0) } },
          effects: [
            {
              op: 'declare',
              params: {
                var_id: { kind: 'literal', value: 'left' },
                init: { kind: 'literal', value: 7 },
              },
            },
          ],
        },
      ],
      { 3: [SLOT, 1, 1], 4: [0, 0, 0] },
    );

    const result = applyIntent(state, moveIntent(3, 4));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.chain).toContainEqual({ level: 5, kind: 'TRIGGER_FIRE', triggerId: `terrain:${SLOT}:3:leave` });
    expect(result.state.triggerRuntime?.numberVars?.[`terrain:${SLOT}:3:left`]).toBe(7);
  });

  it('同一规则在地形多实例上独立执行，变量按实例隔离', () => {
    const { state } = initWith(
      [
        {
          id: 'init',
          when: {
            op: 'turn_start',
            params: { turn: { kind: 'literal', type: 'int', value: 1 } },
          },
          effects: [
            {
              op: 'declare',
              params: {
                var_id: { kind: 'literal', value: 'v' },
                init: { kind: 'literal', value: 0 },
              },
            },
            {
              op: 'change',
              params: {
                var_id: { kind: 'literal', value: 'v' },
                operator: { kind: 'literal', value: '+' },
                param: { kind: 'literal', value: 1 },
              },
            },
          ],
        },
      ],
      { 3: [SLOT, 1, 1], 5: [SLOT, 1, 1] },
    );

    const vars = state.triggerRuntime?.numberVars ?? {};
    expect(vars[`terrain:${SLOT}:3:v`]).toBe(1);
    expect(vars[`terrain:${SLOT}:5:v`]).toBe(1);
  });

  it('相对偏移越界按 no-op 处理', () => {
    const { state, chain } = initWith(
      [
        {
          id: 'out',
          when: {
            op: 'turn_start',
            params: { turn: { kind: 'literal', type: 'int', value: 1 } },
          },
          effects: [
            {
              op: 'spawn_soldier',
              params: {
                tile: atSelfOffset(9, 9),
                force: { kind: 'literal', value: 1 },
                strength: { kind: 'literal', value: 3 },
                movement: { kind: 'literal', value: false },
              },
            },
          ],
        },
      ],
      { 3: [SLOT, 1, 0] },
    );

    expect(chain.some((event) => event.kind === 'TRIGGER_FIRE' && event.triggerId === `terrain:${SLOT}:3:out`)).toBe(true);
    expect(state.tiles.every((tile) => !tile.soldier)).toBe(true);
  });

  it('compileTrigger 为地形实例补变量前缀', () => {
    const rule: TriggerDefV4 = {
      id: 'v',
      when: { op: 'turn_start', params: { turn: { kind: 'literal', type: 'int', value: 1 } } },
      effects: [
        {
          op: 'declare',
          params: {
            var_id: { kind: 'literal', value: 'shared' },
            init: { kind: 'literal', value: 1 },
          },
        },
      ],
    };
    const first = compileTrigger(
      { ...rule, id: 'terrain:64:3:v', terrain: { slot: SLOT, tile: 3, rule_id: 'v' } },
      { selfTile: 3 },
    );
    const second = compileTrigger(
      { ...rule, id: 'terrain:64:5:v', terrain: { slot: SLOT, tile: 5, rule_id: 'v' } },
      { selfTile: 5 },
    );
    const varOf = (compiled: typeof first) => {
      const effect = compiled.source.effects[0];
      if ('kind' in effect) throw new Error('unexpected macro');
      return effect.params.var_id;
    };
    expect(varOf(first)).toMatchObject({ kind: 'literal', value: `terrain:${SLOT}:3:shared` });
    expect(varOf(second)).toMatchObject({ kind: 'literal', value: `terrain:${SLOT}:5:shared` });
  });

  it('CP3：地图级 terrain_refs 解析结果驱动 soldier_enter', () => {
    const { state } = initWithRefs(
      [
        {
          id: 'enter',
          when: { op: 'soldier_enter', params: { tile: atSelfOffset(0, 0) } },
          effects: [
            {
              op: 'update_soldier',
              params: {
                tile: atSelfOffset(0, 0),
                patch: {
                  kind: 'patch',
                  fields: {
                    strength: { kind: 'literal', value: 9 },
                    owner: { kind: 'modifier', modifier: 'unchanged' },
                    movement: { kind: 'modifier', modifier: 'unchanged' },
                  },
                },
              },
            },
          ],
        },
      ],
      { 3: [SLOT, 1, 0], 4: [0, 1, 1] },
    );

    expect(state.triggerRuntime).not.toBeNull();
    const result = applyIntent(state, moveIntent(4, 3));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.chain).toContainEqual({
      level: 5,
      kind: 'TRIGGER_FIRE',
      triggerId: `terrain:${SLOT}:3:enter`,
    });
    expect(result.state.tiles[3].soldier?.strength).toBe(9);
  });

  it('CP3：地图级 terrain_refs 解析结果驱动 soldier_leave', () => {
    const { state } = initWithRefs(
      [
        {
          id: 'leave',
          when: { op: 'soldier_leave', params: { tile: atSelfOffset(0, 0) } },
          effects: [
            {
              op: 'declare',
              params: {
                var_id: { kind: 'literal', value: 'left' },
                init: { kind: 'literal', value: 7 },
              },
            },
          ],
        },
      ],
      { 3: [SLOT, 1, 1], 4: [0, 0, 0] },
    );

    const result = applyIntent(state, moveIntent(3, 4));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.chain).toContainEqual({
      level: 5,
      kind: 'TRIGGER_FIRE',
      triggerId: `terrain:${SLOT}:3:leave`,
    });
    expect(result.state.triggerRuntime?.numberVars?.[`terrain:${SLOT}:3:left`]).toBe(7);
  });

  it('CP3 负向：地形规则内禁用宏实例', () => {
    const issues = validateTerrainRulesV4([
      {
        id: 'macro_rule',
        when: {
          op: 'turn_start',
          params: { turn: { kind: 'literal', type: 'int', value: 1 } },
        },
        effects: [{ kind: 'macro', macroId: 'hint', version: 1, params: {} }],
      },
    ]);
    expect(issues.some((issue) => issue.code === 'trigger.instance.macro_terrain')).toBe(true);
  });
});
