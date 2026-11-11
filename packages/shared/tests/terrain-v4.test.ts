// P7 地形运行时：地形 v4 规则按 anchor 编译，relativeTile 解析为绝对地块。
import { describe, expect, it } from 'vitest';
import type { TerrainRuntimeDef } from '../src/index.js';
import { initState } from '../src/index.js';
import { makeMap } from './helpers.js';

function terrainDef(rulesV4: unknown[]): TerrainRuntimeDef {
  return {
    slot: 64,
    asset_id: 't_aaaaaaaa',
    version: 1,
    name: '测试地形',
    author: 'test',
    logic: {
      schema_version: 2,
      connectivity: 'NORMAL',
      is_stronghold: false,
      counter: 1,
      inactivity: { enter: 0, contact: 0 },
      like: null,
      reach_in: [],
      reach_out: [],
      style: { color: '#888888', transparent: false },
      rule_schema_version: 1,
      rules: [],
      rules_v4: rulesV4,
    },
    textureUrl: null,
    previewUrl: null,
  } as unknown as TerrainRuntimeDef;
}

describe('地形 v4 规则', () => {
  it('anchor + relativeTile 更新自身与相邻地块', () => {
    const map = makeMap({
      rows: 3,
      columns: 3,
      tiles: { 3: [64, 1, 1] },
    });
    const def = terrainDef([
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
              tile: { kind: 'literal', type: 'relativeTile', value: { q: 0, r: 0 } },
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
              tile: { kind: 'literal', type: 'relativeTile', value: { q: 1, r: 0 } },
              force: { kind: 'literal', value: 1 },
              strength: { kind: 'literal', value: 2 },
              movement: { kind: 'literal', value: false },
            },
          },
        ],
      },
    ]);
    const { state, chain } = initState({
      map: { ...map, terrain_defs: [def] },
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

    expect(chain).toContainEqual({
      level: 5,
      kind: 'TRIGGER_FIRE',
      triggerId: 'terrain:64:3:boost',
    });
    expect(state.tiles[3].soldier?.strength).toBe(5);
    expect(state.tiles[4].soldier).toMatchObject({ owner: 1, strength: 2 });
  });
});
