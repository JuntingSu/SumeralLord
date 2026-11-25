// P2 手写 v4 fixture：3 个触发器 + 1 个地图级值组件 + trigger 本地 cid。
import type { MapView } from '../../../src/trigger/domains.js';
import type { TriggerDefV4, ValueLibraryEntry } from '../../../src/trigger/model.js';

export const DEMO_TRIGGERS: TriggerDefV4[] = [
  {
    id: 'opening',
    when: {
      op: 'turn_start',
      params: { turn: { kind: 'literal', type: 'int', value: 1 } },
    },
    components: [
      { cid: 'v1', node: { op: 'current_player', params: {} } },
    ],
    effects: [
      {
        op: 'show_text',
        params: {
          text_id: { kind: 'literal', value: 'opening_text' },
          text: { kind: 'literal', value: '欢迎来到战场' },
          placement: { kind: 'literal', type: 'position', value: 2 },
        },
      },
      {
        op: 'spawn_soldier',
        params: {
          tile: { kind: 'literal', value: 12 },
          force: { kind: 'value', node: { op: 'ref_value', params: { cid: { kind: 'literal', value: 'v1' } } } },
          strength: { kind: 'literal', value: 3 },
          movement: { kind: 'literal', value: false },
        },
      },
    ],
  },
  {
    id: 'central-claim',
    when: {
      op: 'tile_owner_changed',
      params: {
        tile: { kind: 'literal', type: 'tile', value: 12 },
        from: { kind: 'literal', type: 'owner', value: null },
        to: { kind: 'literal', type: 'owner', value: 1 },
      },
    },
    effects: [
      {
        op: 'show_text',
        params: {
          text_id: { kind: 'literal', value: 'central_text' },
          text: { kind: 'literal', value: '中央据点已被占领' },
          placement: { kind: 'literal', type: 'tile', value: 12 },
        },
      },
      {
        op: 'spawn_soldier',
        params: {
          tile: { kind: 'literal', value: 12 },
          force: { kind: 'value', node: { op: 'current_player', params: {} } },
          strength: { kind: 'literal', value: 2 },
          movement: { kind: 'literal', value: false },
        },
      },
    ],
  },
  {
    id: 'blue-gone',
    when: {
      op: 'force_gone',
      params: { force: { kind: 'literal', type: 'seat', value: 2 } },
    },
    effects: [
      {
        op: 'show_text',
        params: {
          text_id: { kind: 'literal', value: 'blue_text' },
          text: { kind: 'literal', value: '蓝方已被消灭' },
          placement: { kind: 'literal', type: 'position', value: 5 },
        },
      },
      {
        op: 'end_game',
        params: { winning_team: { kind: 'literal', value: 1 } },
      },
    ],
  },
];

export const DEMO_VALUE_LIBRARY: ValueLibraryEntry[] = [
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
];

export const DEMO_MAP_VIEW: MapView = {
  seats: () => [
    { value: 1, label: 'P1 红方' },
    { value: 2, label: 'P2 蓝方' },
  ],
  teams: () => [
    { value: 1, label: '队 1' },
    { value: 2, label: '队 2' },
  ],
  flags: () => [
    { value: 1, label: '旗 1' },
    { value: 2, label: '旗 2' },
  ],
  terrains: () => [{ value: 0, label: '平原' }],
  tiles: () => Array.from({ length: 20 }, (_, index) => ({ value: index, label: `t${index}` })),
  triggers: () => DEMO_TRIGGERS.map((trigger) => ({ value: trigger.id, label: trigger.id })),
  texts: () => [
    { value: 'opening_text', label: '开场' },
    { value: 'central_text', label: '中央' },
    { value: 'blue_text', label: '蓝方' },
    { value: 'text_1', label: '文本 1' },
  ],
  vars: () => [{ value: 'var_1', label: '变量 1' }],
  valueCids: () => [
    { value: 'v1', label: 'v1' },
    { value: 'lib_turn', label: 'lib_turn' },
  ],
  paths: () => [
    { value: 'gamestate.turn', label: '当前回合' },
    { value: 'gamestate.phase', label: '当前阶段' },
  ],
  geometry: () => ({ rows: 4, columns: 5, cylindrical: false }),
  containsTile: (tile) => Number.isInteger(tile) && tile >= 0 && tile < 20,
};
