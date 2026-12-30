// P4：MapView、v4 地图校验、域收集与运行时版本门禁。
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { MapFullData, TriggerDefV4 } from '../src/index.js';
import {
  applyIntent,
  buildTriggerMapView,
  initState,
  validateMapData,
  validateMapTriggerIssues,
} from '../src/index.js';
import { DEFAULT_TIME, PLAIN, assignments, makeMap } from './helpers.js';

const V1 = 'v1';

function triggers(): TriggerDefV4[] {
  return [
    {
      id: 'opening',
      when: {
        op: 'turn_start',
        params: { turn: { kind: 'literal', type: 'int', value: 1 } },
      },
      components: [{ cid: V1, node: { op: 'current_player', params: {} } }],
      effects: [
        {
          op: 'show_text',
          params: {
            text_id: { kind: 'literal', value: 'intro' },
            text: { kind: 'literal', value: '欢迎' },
            placement: { kind: 'literal', type: 'position', value: 2 },
          },
        },
        {
          op: 'declare',
          params: {
            var_id: { kind: 'literal', value: 'score' },
            init: { kind: 'literal', value: 0 },
          },
        },
        {
          op: 'spawn_soldier',
          params: {
            tile: { kind: 'literal', value: 1 },
            force: {
              kind: 'value',
              node: { op: 'ref_value', params: { cid: { kind: 'literal', value: V1 } } },
            },
            strength: { kind: 'literal', value: 2 },
            movement: { kind: 'literal', value: false },
          },
        },
      ],
    },
    {
      id: 'claim',
      when: {
        op: 'tile_owner_changed',
        params: {
          tile: { kind: 'literal', type: 'tile', value: 1 },
          from: { kind: 'value', node: { op: 'any_value', params: {} } },
          to: { kind: 'literal', type: 'owner', value: 1 },
        },
      },
      effects: [
        {
          op: 'change',
          params: {
            var_id: { kind: 'literal', value: 'score' },
            operator: { kind: 'literal', value: '+' },
            param: { kind: 'literal', value: 1 },
          },
        },
      ],
    },
  ];
}

function makeV4Map(): MapFullData {
  const map = makeMap({
    rows: 2,
    columns: 3,
    players: [
      { seat: 1, team: 1, flag: 1, name: '红方' },
      { seat: 2, team: 2, flag: 2, name: '蓝方' },
    ],
    tiles: { 1: [PLAIN, 1, 2] },
  });
  return {
    ...map,
    trigger_schema_version: 4,
    triggers: triggers(),
    value_library: [
      {
        cid: 'lib_turn',
        node: {
          op: 'state_value',
          params: {
            path: { kind: 'literal', value: 'gamestate.turn' },
            at: { kind: 'literal', value: 'current' },
          },
        },
      },
    ],
  };
}

describe('MapView', () => {
  it('11 个域与 O(1) tile 判定', () => {
    const context = buildTriggerMapView(makeV4Map());
    const view = context.mapView;

    expect(view.seats().map((option) => option.value)).toEqual([1, 2]);
    expect(view.teams().map((option) => option.value)).toEqual([1, 2]);
    expect(view.flags().map((option) => option.value)).toEqual([1, 2]);
    expect(view.terrains().map((option) => option.value)).toEqual([0, 1, 3, 4, 5]);
    expect(view.tiles()).toHaveLength(6);
    expect(view.triggers().map((option) => option.value)).toEqual(['opening', 'claim']);
    expect(view.texts().map((option) => option.value)).toEqual(['intro']);
    expect(view.vars().map((option) => option.value)).toEqual(['score']);
    expect(view.valueCids().map((option) => option.value).sort()).toEqual(['lib_turn', V1]);
    expect(view.paths().some((option) => option.value === 'gamestate.turn')).toBe(true);

    expect(view.containsTile(0)).toBe(true);
    expect(view.containsTile(5)).toBe(true);
    expect(view.containsTile(6)).toBe(false);
    expect(view.containsTile(-1)).toBe(false);
    expect(context.triggerIds).toEqual(['opening', 'claim']);
    expect(context.textIds).toEqual(['intro']);
    expect(context.varIds).toEqual(['score']);
  });
});

describe('v4 地图校验', () => {
  it('合法 v4 地图通过', () => {
    const map = makeV4Map();
    expect(validateMapData(map)).toBe(true);
    expect(validateMapTriggerIssues(map)).toEqual([]);
  });

  it('v2 触发器地图被拒绝并给出可操作 issue', () => {
    const map = makeV4Map() as unknown as Record<string, unknown>;
    map.trigger_schema_version = 2;
    map.triggers = [
      {
        id: 'old',
        when: { op: 'turn_start', turn: 1 },
        effects: [{ op: 'show_text', text_id: 'x', text: 'x', placement: { kind: 'screen', position: 'top' } }],
      },
    ];
    expect(validateMapData(map)).toBe(false);
    const issues = validateMapTriggerIssues(map);
    expect(issues.some((item) => item.code === 'trigger.instance.schema_version')).toBe(true);
  });

  it('语义错误导致地图不可保存', () => {
    const map = makeV4Map();
    map.triggers = [
      {
        id: 'bad',
        when: {
          op: 'turn_start',
          params: { turn: { kind: 'literal', type: 'int', value: 1 } },
        },
        effects: [
          {
            op: 'set_turn_order',
            params: { order: { kind: 'literal', type: 'List<seat>', value: [1, 1] } },
          },
        ],
      },
    ];
    expect(validateMapData(map)).toBe(false);
    expect(
      validateMapTriggerIssues(map).some((item) => item.code === 'trigger.turn_order_duplicate'),
    ).toBe(true);
  });

  it('campaign_demo v4 通过校验', () => {
    const path = fileURLToPath(
      new URL('../../../backend/static/pve_maps/campaign_demo.json', import.meta.url),
    );
    const map = JSON.parse(readFileSync(path, 'utf8')) as MapFullData;
    expect(map.trigger_schema_version).toBe(4);
    expect(validateMapTriggerIssues(map)).toEqual([]);
    expect(validateMapData(map)).toBe(true);
  });
});

describe('运行时版本门禁', () => {
  const init = (map: MapFullData) =>
    initState({
      map,
      seatAssignments: assignments(
        { seat: 1, playerId: 1 },
        { seat: 2, playerId: null, isAI: true },
      ),
      timeSettings: DEFAULT_TIME,
      seed: 'v4',
      triggerMode: true,
      controlledSeat: 1,
      humanPlayerId: 1,
    });

  it('initState 拒绝旧版触发器地图', () => {
    const map = makeV4Map() as unknown as Record<string, unknown>;
    map.trigger_schema_version = 2;
    expect(() => init(map as unknown as MapFullData)).toThrow(/旧版触发器/);
  });

  it('applyIntent 拒绝旧版运行时存档', () => {
    const { state } = init(makeV4Map());
    const legacy = {
      ...state,
      triggerRuntime: state.triggerRuntime
        ? { ...state.triggerRuntime, schemaVersion: 3 }
        : null,
    };
    expect(() =>
      applyIntent(legacy, {
        actor: { kind: 'PLAYER', seat: 1 },
        intent: { intentType: 'SWITCH_PHASE' },
      }),
    ).toThrow(/触发器运行时版本/);
  });
});
