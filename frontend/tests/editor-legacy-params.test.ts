import { describe, expect, it } from 'vitest';
import { createTriggerParamHelpers } from '../src/editor/legacy/trigger-params';

const helpers = createTriggerParamHelpers({
  PHASES: ['PREPARE', 'ACTION', 'ADD_POINT', 'END'],
  TERRAINS: [0, 1, 3, 4, 5],
  TERRAIN_ALIASES: { 虚空: 5, 平原: 0, 海洋: 3, 山地: 4, 据点: 1 },
  SCREEN_POSITIONS: [
    'top',
    'center',
    'bottom',
    'left',
    'right',
    'top-left',
    'top-right',
    'bottom-left',
    'bottom-right',
  ],
  AI_LEVELS: [1, 2, 3, 255],
});

const ctx = {
  total: 10,
  seats: new Set([1, 2]),
  teams: new Set([1, 2]),
  seatCount: 2,
  ids: new Set(['t1', 't2']),
  texts: new Set(['text_01']),
  vars: new Set(['v1']),
};

const P = (type: string, extra: Record<string, unknown> = {}) => ({
  key: 'x',
  type,
  label: '参数',
  ...extra,
});

describe('legacy 参数转换（纯函数）', () => {
  it('整数与 min/max', () => {
    expect(helpers.convertParam(P('int', { min: 1 }), '5', ctx)).toBe(5);
    expect(() => helpers.convertParam(P('int', { min: 1 }), '0', ctx)).toThrow('不能小于 1');
    expect(() => helpers.convertParam(P('int'), '1.5', ctx)).toThrow('需为整数');
  });

  it('地块边界', () => {
    expect(helpers.convertParam(P('tile'), '9', ctx)).toBe(9);
    expect(() => helpers.convertParam(P('tile'), '10', ctx)).toThrow('0..9');
  });

  it('势力/归属/队伍', () => {
    expect(helpers.convertParam(P('force'), '2', ctx)).toBe(2);
    expect(helpers.convertParam(P('force'), 'player', ctx)).toBe('player');
    expect(() => helpers.convertParam(P('force'), '3', ctx)).toThrow('现有势力座次');
    expect(helpers.convertParam(P('owner'), 'any', ctx)).toBe('any');
    expect(helpers.convertParam(P('owner'), 'null', ctx)).toBe('null');
    expect(() => helpers.convertParam(P('owner'), '0', ctx)).toThrow('现有势力座次');
    expect(helpers.convertParam(P('team'), '2', ctx)).toBe(2);
    expect(() => helpers.convertParam(P('team'), '3', ctx)).toThrow('已有的队伍编号');
  });

  it('地形别名/布尔/难度/迷雾/位置', () => {
    expect(helpers.convertParam(P('terrain'), '虚空', ctx)).toBe(5);
    expect(helpers.convertParam(P('terrain'), '1', ctx)).toBe(1);
    expect(helpers.convertParam(P('bool'), 'false', ctx)).toBe(false);
    expect(helpers.convertParam(P('difficulty', { values: [1, 2, 255] }), '255', ctx)).toBe(255);
    expect(() => helpers.convertParam(P('difficulty', { values: [1, 2, 255] }), '3', ctx)).toThrow();
    expect(helpers.convertParam(P('tileFogMode'), 'flip', ctx)).toBe('flip');
    expect(helpers.convertParam(P('position'), 'top-right', ctx)).toBe('top-right');
  });

  it('placement / 列表 / 行动顺序', () => {
    expect(helpers.convertParam(P('placement'), 'tile:3', ctx)).toEqual({ kind: 'tile', tile: 3 });
    expect(helpers.convertParam(P('placement'), 'screen:bottom-left', ctx)).toEqual({
      kind: 'screen',
      position: 'bottom-left',
    });
    expect(helpers.convertParam(P('tileList'), '1, 2, 3', ctx)).toEqual([1, 2, 3]);
    expect(helpers.convertParam(P('seatList'), '1,2', ctx)).toEqual([1, 2]);
    expect(() => helpers.convertParam(P('seatList'), '1,1', ctx)).toThrow('不重复');
    expect(() => helpers.convertParam(P('orderEditor'), '1', ctx)).toThrow('全部 2 个');
  });

  it('哨兵值', () => {
    expect(helpers.convertParam(P('int', { unchanged: true }), 'unchanged', ctx)).toBe('unchanged');
    expect(helpers.convertParam(P('bool', { flipped: true }), 'flipped', ctx)).toBe('flipped');
    expect(helpers.convertParam(P('force', { any: true }), 'any', ctx)).toBe('any');
  });

  it('值组件类型判定', () => {
    expect(helpers.refKindOf({ op: 'spawn_soldier' }, { key: 'tile', type: 'tile' })).toBe('tile');
    expect(helpers.refKindOf({ op: 'update_force' }, { key: 'name', type: 'text' })).toBe('textValue');
    expect(helpers.refKindOf({ op: 'declare' }, { key: 'var_id', type: 'text' })).toBe('var');
    expect(helpers.refKindOf({ op: 'state_assert' }, { key: 'path', type: 'statePath' })).toBeNull();
    expect(helpers.refFilterType('tileList')).toBe('tile');
    expect(helpers.refFilterType('seatList')).toBe('seat');
    expect(helpers.isListRefKind('intList')).toBe(true);
    expect(helpers.refStateKindOk('terrain', 'int')).toBe(true);
    expect(helpers.refStateKindOk('bool', 'int')).toBe(false);
    expect(helpers.pathArgFilterType('tile')).toBe('tile');
    expect(helpers.pathArgStateKindOk('int', 'tile')).toBe(true);
  });
});
