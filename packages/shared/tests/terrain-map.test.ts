import { describe, expect, it } from 'vitest';
import { TERRAIN, TERRAIN_SLOT_MIN, type MapFileData, type TerrainRef } from '../src/types.js';
import { validateMapData } from '../src/maps/validate.js';
import {
  collectTerrainUsage,
  deleteTerrainRef,
  normalizeTerrainRefs,
} from '../src/maps/terrain-remap.js';
import { TerrainCatalog, type TerrainRuntimeDef } from '../src/terrain-catalog.js';
import type { TerrainLogic } from '../src/assets.js';

function refs(...slotsAndIds: Array<[number, string]>): TerrainRef[] {
  return slotsAndIds.map(([slot, asset_id]) => ({ slot, asset_id, version: 1 }));
}

function baseMap(overrides: Partial<MapFileData> = {}): MapFileData {
  const row = 3;
  const column = 4;
  return {
    version: 1,
    title: 't',
    description: '',
    author: 'a',
    timestamp: '2026-01-01 00:00:00.0000000',
    row,
    column,
    random_spawn: false,
    cylindrical_map: false,
    fog_mode: false,
    online_time_settings: { total_time: 1, round_time: 1, time_bonus: 0 },
    tags: [],
    player_num: 1,
    player_list: [{ name: 'P1', team: 1, computer: 255, seat: 1, flag: 1 }],
    battlefield: Array.from({ length: row * column }, () => [TERRAIN.PLAIN, 128, 0] as [number, number, number]),
    ...overrides,
  };
}

function logic(patch: Partial<TerrainLogic> = {}): TerrainLogic {
  return {
    schema_version: 2,
    connectivity: 'NORMAL',
    is_stronghold: false,
    counter: 1,
    inactivity: { enter: null, contact: null },
    like: null,
    reach_in: [],
    reach_out: [],
    style: { color: '#123456', transparent: false },
    rule_schema_version: 1,
    rules: [],
    ...patch,
  };
}

function def(slot: number, patch: Partial<TerrainLogic> = {}): TerrainRuntimeDef {
  return {
    slot,
    asset_id: `t_${String(slot).padStart(8, '0')}`,
    version: 1,
    name: `地形${slot}`,
    author: 'a',
    logic: logic(patch),
    textureUrl: null,
    previewUrl: null,
  };
}

describe('terrain_refs validation', () => {
  it('accepts contiguous slots and custom battlefield terrain', () => {
    const map = baseMap({
      terrain_refs: refs([64, 't_aaaaaaaa'], [65, 't_bbbbbbbb']),
    });
    map.battlefield[0] = [64, 1, 3];
    map.battlefield[1] = [65, 128, 0];
    expect(validateMapData(map)).toBe(true);
  });

  it('allows trigger terrain params that reference imported slots', () => {
    const map = baseMap({
      terrain_refs: refs([64, 't_aaaaaaaa']),
      trigger_schema_version: 2,
      triggers: [
        {
          id: 't1',
          when: { op: 'turn_start', turn: 'any' },
          effects: [{ op: 'set_terrain', tile: 0, terrain: 64 }],
        },
      ],
    });
    expect(validateMapData(map)).toBe(true);
    map.triggers![0].effects[0] = { op: 'set_terrain', tile: 0, terrain: 65 };
    expect(validateMapData(map)).toBe(false);
  });

  it('rejects gaps, bad ids, bad versions and out-of-range slots', () => {
    expect(
      validateMapData(baseMap({ terrain_refs: [{ slot: 65, asset_id: 't_aaaaaaaa', version: 1 }] })),
    ).toBe(false);
    expect(
      validateMapData(baseMap({ terrain_refs: [{ slot: 64, asset_id: 'bad', version: 1 }] })),
    ).toBe(false);
    expect(
      validateMapData(baseMap({ terrain_refs: [{ slot: 64, asset_id: 't_aaaaaaaa', version: 0 }] })),
    ).toBe(false);
    expect(
      validateMapData(baseMap({ terrain_refs: [{ slot: 63, asset_id: 't_aaaaaaaa', version: 1 }] })),
    ).toBe(false);
  });
});

describe('deleteTerrainRef', () => {
  it('removes the slot, renumbers later slots, and remaps tiles/triggers', () => {
    const map = baseMap({
      terrain_refs: refs([64, 't_aaaaaaaa'], [65, 't_bbbbbbbb'], [66, 't_cccccccc']),
      trigger_schema_version: 2,
      triggers: [
        {
          id: 't1',
          when: { op: 'turn_start', turn: 'any' },
          effects: [{ op: 'set_terrain', tile: 0, terrain: 66 }],
        },
      ],
    });
    map.battlefield[0] = [64, 1, 3];
    map.battlefield[1] = [65, 1, 3];
    map.battlefield[2] = [66, 128, 0];

    const usage = collectTerrainUsage(map, 65);
    expect(usage).toEqual({ tiles: 1, triggers: 0 });

    const deleted = deleteTerrainRef(map, 65);
    expect(deleted.tiles).toBe(1);
    expect(map.terrain_refs?.map((r) => r.slot)).toEqual([64, 65]);
    expect(map.terrain_refs?.[1].asset_id).toBe('t_cccccccc');
    expect(map.battlefield[0][0]).toBe(64);
    expect(map.battlefield[1][0]).toBe(TERRAIN.PLAIN);
    expect(map.battlefield[2][0]).toBe(65);
    expect((map.triggers![0].effects[0] as { terrain: number }).terrain).toBe(65);
  });

  it('remaps terrain values in state_assert and list refs', () => {
    const map = baseMap({
      terrain_refs: refs([64, 't_aaaaaaaa'], [65, 't_bbbbbbbb'], [66, 't_cccccccc']),
      trigger_schema_version: 2,
      triggers: [
        {
          id: 't1',
          when: {
            op: 'state_assert',
            path: 'gamestate.tiles.{tile}.terrain',
            args: { tile: 0 },
            cmp: '=',
            value: 66,
          },
          effects: [
            {
              op: 'set_terrain',
              tile: 0,
              refs: { terrain: { list: [66, 64] } },
            } as never,
          ],
        },
      ],
    });
    deleteTerrainRef(map, 65);
    const trigger = map.triggers![0];
    expect((trigger.when as { value: number }).value).toBe(65);
    const refsRaw = (trigger.effects[0] as unknown as { refs: { terrain: { list: number[] } } }).refs;
    expect(refsRaw.terrain.list).toEqual([65, 64]);
  });
});

describe('normalizeTerrainRefs', () => {
  it('compacts slots and remaps battlefield/triggers', () => {
    const map = baseMap({
      terrain_refs: refs([64, 't_aaaaaaaa'], [67, 't_bbbbbbbb']),
      trigger_schema_version: 2,
      triggers: [
        {
          id: 't1',
          when: { op: 'turn_start', turn: 'any' },
          effects: [{ op: 'set_terrain', tile: 0, terrain: 67 }],
        },
      ],
    });
    map.battlefield[0] = [67, 1, 3];
    normalizeTerrainRefs(map);
    expect(map.terrain_refs?.map((r) => r.slot)).toEqual([64, 65]);
    expect(map.battlefield[0][0]).toBe(65);
    expect((map.triggers![0].effects[0] as { terrain: number }).terrain).toBe(65);
  });
});

describe('TerrainCatalog', () => {
  const geo = { rows: 3, columns: 4, cylindrical: false };

  it('uses custom reach_out for jumps and rejects full-break targets', () => {
    const catalog = new TerrainCatalog([
      def(64, { reach_out: [{ dq: 2, dr: 0 }] }),
      def(65, { connectivity: 'FULL_BREAK' }),
    ]);
    const customSource = (index: number): number => (index === 0 ? 64 : TERRAIN.PLAIN);
    expect(catalog.canReach(0, 2, customSource, geo)).toBe(true);
    expect(catalog.canReach(0, 1, customSource, geo)).toBe(false);
    expect(catalog.canReach(0, 5, customSource, geo)).toBe(false);

    const breakTarget = (index: number): number => (index === 5 ? 65 : TERRAIN.PLAIN);
    expect(catalog.canReach(0, 5, breakTarget, geo)).toBe(false);
  });

  it('uses target reach_in from a builtin source', () => {
    const catalog = new TerrainCatalog([def(64, { reach_in: [{ dq: -1, dr: 0 }] })]);
    const targetCustom = (index: number): number => (index === 1 ? 64 : TERRAIN.PLAIN);
    // index 0 -> index 1: 源相对目标 = (-1, 0)，命中 reach_in
    expect(catalog.canReach(0, 1, targetCustom, geo)).toBe(true);
    // index 2 -> index 1: 源相对目标 = (+1, 0)，不命中
    expect(catalog.canReach(2, 1, targetCustom, geo)).toBe(false);
  });

  it('maps inactivity prefixes with like on the source terrain', () => {
    const catalog = new TerrainCatalog([def(64, { like: 'ocean' })]);
    expect(catalog.matchesInactivityFrom('ocean', 64)).toBe(true);
    expect(catalog.matchesInactivityFrom('plain', 64)).toBe(false);
    expect(catalog.matchesInactivityFrom('any', 0)).toBe(true);
    expect(catalog.matchesInactivityFrom(null, 0)).toBe(false);
  });

  it('keeps builtin behavior and counters', () => {
    const catalog = new TerrainCatalog([def(64, { connectivity: 'HALF', is_stronghold: true, counter: 7 })]);
    expect(catalog.isHalf(64)).toBe(true);
    expect(catalog.isStronghold(64)).toBe(true);
    expect(catalog.counterOf(64)).toBe(7);
    expect(catalog.isFullBreak(TERRAIN.MOUNTAIN)).toBe(true);
    expect(catalog.canReach(0, 1, () => TERRAIN.PLAIN, geo)).toBe(true);
  });
});
