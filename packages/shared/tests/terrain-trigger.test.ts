import { describe, expect, it } from 'vitest';
import {
  TERRAIN,
  initState,
  applyIntent,
  type MapFullData,
  type TerrainLogic,
  type TerrainRuntimeDef,
  type TerrainRule,
} from '../src/index.js';
import { act, makeMap, startGame } from './helpers.js';

const GEO = { rows: 3, columns: 4, cylindrical: false };

function logic(rules: TerrainRule[], patch: Partial<TerrainLogic> = {}): TerrainLogic {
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
    rules,
    ...patch,
  };
}

function def(slot: number, rules: TerrainRule[], patch: Partial<TerrainLogic> = {}): TerrainRuntimeDef {
  return {
    slot,
    asset_id: `t_${String(slot).padStart(8, '0')}`,
    version: 1,
    name: `地形${slot}`,
    author: 'a',
    logic: logic(rules, patch),
    textureUrl: null,
    previewUrl: null,
  };
}

function mapWith(
  battlefield: MapFullData['battlefield'],
  defs: TerrainRuntimeDef[],
  triggers: MapFullData['triggers'] = [],
): MapFullData & { terrain_defs: TerrainRuntimeDef[] } {
  return {
    id: 'test',
    version: 1,
    title: 't',
    description: '',
    author: 'a',
    timestamp: '2026-01-01 00:00:00.0000000',
    row: 3,
    column: 4,
    random_spawn: false,
    cylindrical_map: false,
    fog_mode: false,
    online_time_settings: { total_time: 1, round_time: 1, time_bonus: 0 },
    tags: [],
    player_num: 2,
    player_list: [
      { name: 'P1', team: 1, computer: 255, seat: 1, flag: 1 },
      { name: 'P2', team: 2, computer: 255, seat: 2, flag: 2 },
    ],
    battlefield,
    trigger_schema_version: triggers.length > 0 ? 2 : undefined,
    triggers,
    terrain_refs: defs.map((d) => ({ slot: d.slot, asset_id: d.asset_id, version: d.version })),
    terrain_defs: defs,
  };
}

function emptyBoard(): MapFullData['battlefield'] {
  return Array.from({ length: 12 }, () => [TERRAIN.PLAIN, 128, 0] as [number, number, number]);
}

function init(map: MapFullData & { terrain_defs?: TerrainRuntimeDef[] }) {
  return initState({
    map,
    seatAssignments: [
      { seat: 1, playerId: 1, isAI: false },
      { seat: 2, playerId: 2, isAI: false },
    ],
    seed: 'seed',
    timeSettings: { stepTime: 60, gameTime: 600, additionalTime: 0 },
    triggerMode: true,
  });
}

describe('地形触发器运行时', () => {
  it('兵进入地形时触发；同一队列内地形触发器先于地图触发器', () => {
    const board = emptyBoard();
    board[0] = [TERRAIN.PLAIN, 1, 2];
    board[1] = [64, 128, 0];
    board[11] = [TERRAIN.PLAIN, 2, 2];
    const enterRule: TerrainRule = {
      id: 'r1',
      when: { op: 'soldier_enter' },
      effects: [
        {
          op: 'update_soldier',
          tiles: [{ q: 0, r: 0 }],
          patch: { strength: 9, owner: 'unchanged', movement: 'unchanged' },
        },
      ],
    };
    const map = mapWith(board, [
      def(64, [enterRule], {
        reach_in: [{ dq: -1, dr: 0 }],
        reach_out: [{ dq: 1, dr: 0 }],
      }),
    ], [
      {
        id: 'map1',
        when: { op: 'tile_owner_changed', tile: 1, from: 'null', to: 'player' },
        effects: [
          {
            op: 'update_soldier',
            tile: 1,
            patch: { strength: 7, owner: 'unchanged', movement: 'unchanged' },
          },
        ],
      },
    ]);
    const { state } = init(map);
    expect(state.triggerMode).toBe(true);
    const result = applyIntent(state, {
      actor: { kind: 'PLAYER', seat: 1 },
      intent: { intentType: 'MOVE', from: 0, to: 1 },
    });
    expect(result.ok).toBe(true);
    // 地形触发器先把兵力改成 9，地图触发器随后改成 7
    expect(result.state.tiles[1].soldier?.strength).toBe(7);
  });

  it('多个地形实例同时触发时按槽位→地块排序', () => {
    const board = emptyBoard();
    board[0] = [64, 128, 0];
    board[1] = [65, 128, 0];
    board[2] = [TERRAIN.PLAIN, 1, 1];
    board[11] = [TERRAIN.PLAIN, 2, 1];
    const rule = (strength: number, q: number): TerrainRule => ({
      id: 'r1',
      when: { op: 'turn_start', turn: 'any' },
      effects: [
        {
          op: 'update_soldier',
          tiles: [{ q, r: 0 }],
          patch: { strength, owner: 'unchanged', movement: 'unchanged' },
        },
      ],
    });
    // 槽位 64 在 tile0，先执行，把 tile2 改成 9；槽位 65 在 tile1，后执行改成 8
    const map = mapWith(board, [def(64, [rule(9, 2)]), def(65, [rule(8, 1)])]);
    const { state } = init(map);
    expect(state.tiles[2].soldier?.strength).toBe(8);
  });

  it('地形触发器的变量按实例隔离', () => {
    const board = emptyBoard();
    board[0] = [64, 128, 0];
    board[1] = [64, 128, 0];
    board[2] = [TERRAIN.PLAIN, 1, 1];
    board[11] = [TERRAIN.PLAIN, 2, 1];
    const rule: TerrainRule = {
      id: 'r1',
      when: { op: 'turn_start', turn: 'any' },
      effects: [
        { op: 'declare', var_id: 'n', init: 0 },
        { op: 'change', var_id: 'n', operator: '+', param: 1 },
      ],
    };
    const map = mapWith(board, [def(64, [rule])]);
    const { state } = init(map);
    // 两个实例各自 declare/change；实例键包含槽位与地块
    expect(state.triggerRuntime?.numberVars?.['terrain:64:0:n']).toBe(1);
    expect(state.triggerRuntime?.numberVars?.['terrain:64:1:n']).toBe(1);
  });

  it('自定义地形 reach_out 允许跳跃移动；计数/据点性来自逻辑', () => {
    const map = makeMap({ rows: 3, columns: 4, tiles: { 0: [64, 1, 3], 1: [TERRAIN.PLAIN, 128, 0], 2: [TERRAIN.PLAIN, 128, 0] } }) as MapFullData & {
      terrain_defs: TerrainRuntimeDef[];
    };
    const terrainDef = def(64, [], {
      reach_out: [{ dq: 2, dr: 0 }],
      counter: 7,
      is_stronghold: true,
    });
    map.terrain_refs = [{ slot: 64, asset_id: terrainDef.asset_id, version: 1 }];
    map.terrain_defs = [terrainDef];
    const { state } = startGame(map);
    expect(state.tiles[0].soldier?.counter).toBe(7);
    // 手动进入行动阶段并给兵移动力（不跑准备阶段）
    state.phase = 'ACTION';
    state.currentSeat = 1;
    state.tiles[0].soldier!.hasMovement = true;
    expect(act(state, 1, { intentType: 'MOVE', from: 0, to: 2 })).toMatchObject({ ok: true });
    expect(act(state, 1, { intentType: 'MOVE', from: 0, to: 1 })).toMatchObject({
      ok: false,
      reason: 'ILLEGAL_MOVE',
    });
  });
});
