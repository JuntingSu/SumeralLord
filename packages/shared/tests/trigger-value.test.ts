// 触发器值组件：校验、列表/嵌套参数、引用值与运行时求值。
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TIME,
  EMPTY,
  PLAIN,
  assignments,
  makeMap,
} from './helpers.js';
import {
  evaluatePathArg,
  evaluateValueRef,
  initState,
  resolveStatePath,
  validateMapData,
} from '../src/index.js';
import type {
  GameState,
  MapFullData,
  TriggerDef,
  ValueEvalEnv,
} from '../src/index.js';

const turnStart: TriggerDef['when'] = { op: 'turn_start', turn: 1 };

const tileOwnerFilter = (cid: string, owner = 1): TriggerDef['when'] => ({
  op: 'state_assert',
  cid,
  path: 'gamestate.tiles.{tile}.soldier.owner',
  cmp: '=',
  value: owner,
  args: { tile: { any: true } },
});

const seatAliveFilter = (cid: string): TriggerDef['when'] => ({
  op: 'state_assert',
  cid,
  path: 'gamestate.forces.{seat}.alive',
  cmp: '=',
  value: true,
  args: { seat: { any: true } },
});

function mapWithTriggers(
  triggers: TriggerDef[],
  tiles: Record<number, [number, number, number]> = {
    0: [PLAIN, 1, 2],
    1: [PLAIN, 1, 1],
    2: [PLAIN, 2, 1],
  },
): MapFullData {
  return {
    ...makeMap({ rows: 3, columns: 3, tiles }),
    trigger_schema_version: 2,
    triggers,
  };
}

function start(
  triggers: TriggerDef[],
  tiles: Record<number, [number, number, number]> = {
    0: [PLAIN, 1, 2],
    1: [PLAIN, 1, 1],
    2: [PLAIN, 2, 1],
  },
): GameState {
  const map = mapWithTriggers(triggers, tiles);
  return initState({
    map,
    seatAssignments: assignments({ seat: 1, playerId: 1 }, { seat: 2, playerId: 2 }),
    timeSettings: DEFAULT_TIME,
    seed: 'value-seed',
    triggerMode: true,
    controlledSeat: 1,
    humanPlayerId: 1,
  }).state;
}

function valueEnv(state: GameState): ValueEvalEnv {
  return {
    state,
    resolveState: (path) => resolveStatePath(state, path),
    resolveRef: () => undefined,
  };
}

describe('值组件校验', () => {
  it('接受列表值：字面量 + 状态列表 + 引用值', () => {
    const trig = {
      id: 't',
      when: { op: 'and', items: [turnStart, tileOwnerFilter('f')] },
      effects: [
        {
          op: 'set_fog',
          enabled: true,
          reveal: [],
          hide: [],
          refs: {
            reveal: {
              list: [
                0,
                1,
                { gamestate: 'gamestate.tiles.{tile}.soldier.strength', args: { tile: { any: true } } },
                { ref: 'f' },
              ],
            },
          },
        },
      ],
    } as TriggerDef;
    expect(validateMapData(mapWithTriggers([trig]))).toBe(true);
  });

  it('接受显式前态值', () => {
    const trig = {
      id: 't',
      when: turnStart,
      effects: [
        {
          op: 'remove_soldier',
          tile: 0,
          refs: { tile: { gamestate: 'gamestate.turn', at: 'before' } },
        },
      ],
    } as TriggerDef;
    expect(validateMapData(mapWithTriggers([trig]))).toBe(true);
  });

  it('拒绝空列表、any 元素、混类型、深度超过 5', () => {
    const fog = (refs: unknown): TriggerDef =>
      ({
        id: 't',
        when: turnStart,
        effects: [{ op: 'set_fog', enabled: true, reveal: [], hide: [], refs }],
      }) as TriggerDef;
    expect(validateMapData(mapWithTriggers([fog({ reveal: { list: [] } })]))).toBe(false);
    expect(
      validateMapData(mapWithTriggers([fog({ reveal: { list: [{ any: true }] } })])),
    ).toBe(false);
    expect(validateMapData(mapWithTriggers([fog({ reveal: { list: [0, 'x'] } })]))).toBe(false);

    let nested: unknown = 0;
    for (let i = 0; i < 6; i++) nested = { list: [nested] };
    expect(validateMapData(mapWithTriggers([fog({ reveal: nested })]))).toBe(false);
  });

  it('一个组件最多一个列表值参数', () => {
    const trig = {
      id: 't',
      when: turnStart,
      effects: [
        {
          op: 'set_fog',
          enabled: true,
          reveal: [],
          hide: [],
          refs: { reveal: { list: [0] }, hide: { list: [1] } },
        },
      ],
    } as TriggerDef;
    expect(validateMapData(mapWithTriggers([trig]))).toBe(false);
  });

  it('set_turn_order 不参与值组件体系', () => {
    const trig = {
      id: 't',
      when: { op: 'and', items: [turnStart, seatAliveFilter('s')] },
      effects: [{ op: 'set_turn_order', order: [1, 2], refs: { order: { ref: 's' } } }],
    } as TriggerDef;
    expect(validateMapData(mapWithTriggers([trig]))).toBe(false);

    const literal = {
      id: 't',
      when: turnStart,
      effects: [{ op: 'set_turn_order', order: [1, 2] }],
    } as TriggerDef;
    expect(validateMapData(mapWithTriggers([literal]))).toBe(true);
  });

  it('拒绝引用类型不匹配与非筛选条件', () => {
    const mismatch = {
      id: 't',
      when: { op: 'and', items: [turnStart, seatAliveFilter('s')] },
      effects: [
        { op: 'set_fog', enabled: true, reveal: [], hide: [], refs: { reveal: { ref: 's' } } },
      ],
    } as TriggerDef;
    expect(validateMapData(mapWithTriggers([mismatch]))).toBe(false);

    const nonFilter = {
      id: 't',
      when: { op: 'and', items: [turnStart, { op: 'turn_start', turn: 1, cid: 'x' }] },
      effects: [
        { op: 'set_fog', enabled: true, reveal: [], hide: [], refs: { reveal: { ref: 'x' } } },
      ],
    } as TriggerDef;
    expect(validateMapData(mapWithTriggers([nonFilter]))).toBe(false);
  });

  it('拒绝引用成环（包括 args 里的引用）', () => {
    const c1 = {
      op: 'state_assert',
      cid: 'c1',
      path: 'gamestate.tiles.{tile}.soldier.owner',
      cmp: '=',
      value: 1,
      args: { tile: { ref: 'c2' } },
    } as TriggerDef['when'];
    const c2 = {
      op: 'state_assert',
      cid: 'c2',
      path: 'gamestate.tiles.{tile}.soldier.owner',
      cmp: '=',
      value: 1,
      args: { tile: { ref: 'c1' } },
    } as TriggerDef['when'];
    const trig = {
      id: 't',
      when: { op: 'and', items: [c1, c2] },
      effects: [{ op: 'remove_soldier', tile: 0, refs: { tile: { ref: 'c1' } } }],
    } as TriggerDef;
    expect(validateMapData(mapWithTriggers([trig]))).toBe(false);
  });

  it('拒绝动态路径参数类型错误', () => {
    const trig = {
      id: 't',
      when: turnStart,
      effects: [
        {
          op: 'spawn_soldier',
          tile: 0,
          force: 1,
          strength: 1,
          movement: true,
          refs: {
            tile: {
              gamestate: 'gamestate.tiles.{tile}.soldier.strength',
              args: { tile: 'x' },
            },
          },
        },
      ],
    } as TriggerDef;
    expect(validateMapData(mapWithTriggers([trig]))).toBe(false);
  });

  it('接受 state_assert args 里的列表值', () => {
    const trig = {
      id: 't',
      when: {
        op: 'state_assert',
        cid: 'f',
        path: 'gamestate.tiles.{tile}.soldier.owner',
        cmp: '=',
        value: 1,
        args: { tile: { list: [0, 1] } },
      },
      effects: [{ op: 'remove_soldier', tile: 0, refs: { tile: { ref: 'f' } } }],
    } as TriggerDef;
    expect(validateMapData(mapWithTriggers([trig]))).toBe(true);
  });
});

describe('值组件运行时', () => {
  it('列表字面量按元素展开', () => {
    const state = start([
      {
        id: 't',
        when: tileOwnerFilter('f'),
        effects: [{ op: 'remove_soldier', tile: 0, refs: { tile: { list: [0, 1] } } }],
      },
    ]);
    expect(state.tiles[0].soldier).toBeNull();
    expect(state.tiles[1].soldier).toBeNull();
  });

  it('列表值可以混入引用值并去重', () => {
    const state = start([
      {
        id: 't',
        when: tileOwnerFilter('f', 2),
        effects: [
          { op: 'remove_soldier', tile: 0, refs: { tile: { list: [0, { ref: 'f' }, 0] } } },
        ],
      },
    ]);
    expect(state.tiles[0].soldier).toBeNull();
    expect(state.tiles[1].soldier).not.toBeNull();
    expect(state.tiles[2].soldier).toBeNull();
  });

  it('标量值组件替换参数（当前值）', () => {
    const state = start(
      [
        {
          id: 't',
          when: tileOwnerFilter('f'),
          effects: [
            {
              op: 'spawn_soldier',
              tile: 0,
              force: 1,
              strength: 3,
              movement: true,
              refs: { tile: { gamestate: 'gamestate.turn' } },
            },
          ],
        },
      ],
      {
        0: [PLAIN, 1, 2],
        1: [PLAIN, EMPTY, 0],
        2: [PLAIN, 2, 1],
      },
    );
    expect(state.tiles[1].soldier?.owner).toBe(1);
    expect(state.tiles[1].soldier?.strength).toBe(3);
  });

  it('state_assert args 的列表值产出筛选列表', () => {
    const state = start([
      {
        id: 't',
        when: {
          op: 'state_assert',
          cid: 'f',
          path: 'gamestate.tiles.{tile}.soldier.owner',
          cmp: '=',
          value: 1,
          args: { tile: { list: [0, 1] } },
        },
        effects: [{ op: 'remove_soldier', tile: 0, refs: { tile: { ref: 'f' } } }],
      },
    ]);
    expect(state.tiles[0].soldier).toBeNull();
    expect(state.tiles[1].soldier).toBeNull();
  });

  it('运行时空列表：标量展开不执行', () => {
    const state = start([
      {
        id: 't',
        when: {
          op: 'or',
          items: [
            tileOwnerFilter('main'),
            {
              op: 'state_assert',
              cid: 'empty',
              path: 'gamestate.tiles.{tile}.soldier.owner',
              cmp: '=',
              value: 99,
              args: { tile: { list: [0, 1] } },
            },
          ],
        },
        effects: [{ op: 'remove_soldier', tile: 0, refs: { tile: { ref: 'empty' } } }],
      },
    ]);
    expect(state.tiles[0].soldier).not.toBeNull();
    expect(state.tiles[1].soldier).not.toBeNull();
  });

  it('求值器：列表扁平化、去重、规范排序', () => {
    const state = start([]);
    const value = evaluateValueRef(
      { list: [3, 1, 1, { list: [2] }] },
      'tile',
      valueEnv(state),
    );
    expect(value).toEqual({ kind: 'list', type: 'tile', values: [1, 2, 3] });
  });

  it('求值器：数字列表按数值排序去重', () => {
    const state = start([]);
    expect(evaluateValueRef({ list: [3, 1, 3, 2] }, 'intList', valueEnv(state))).toEqual({
      kind: 'list',
      type: 'int',
      values: [1, 2, 3],
    });
  });

  it('求值器：引用值去重排序，空引用返回空列表', () => {
    const state = start([]);
    const env: ValueEvalEnv = {
      state,
      resolveState: (path) => resolveStatePath(state, path),
      resolveRef: (cid) =>
        cid === 'f' ? { type: 'tile', values: [2, 0, 2] } : { type: 'tile', values: [] },
    };
    expect(evaluateValueRef({ ref: 'f' }, 'tile', env)).toEqual({
      kind: 'list',
      type: 'tile',
      values: [0, 2],
    });
    expect(evaluateValueRef({ ref: 'empty' }, 'tile', env)).toEqual({
      kind: 'list',
      type: 'tile',
      values: [],
    });
  });

  it('求值器：当前/前态标量', () => {
    const state = start([]);
    const calls: Array<[string, string]> = [];
    const env: ValueEvalEnv = {
      state,
      resolveState: (path, at) => {
        calls.push([path, at]);
        return at === 'before' ? 7 : 8;
      },
      resolveRef: () => undefined,
    };
    expect(evaluateValueRef({ gamestate: 'gamestate.turn', at: 'before' }, 'int', env)).toEqual({
      kind: 'scalar',
      value: 7,
    });
    expect(calls[0]).toEqual(['gamestate.turn', 'before']);
    expect(evaluateValueRef({ gamestate: 'gamestate.turn' }, 'int', env)).toEqual({
      kind: 'scalar',
      value: 8,
    });
  });

  it('求值器：路径参数列表让当前值变成列表', () => {
    const state = start([]);
    const env = valueEnv(state);
    expect(
      evaluateValueRef(
        {
          gamestate: 'gamestate.tiles.{tile}.terrain',
          args: { tile: { list: [0, 1, 2] } },
        },
        'tile',
        env,
      ),
    ).toEqual({ kind: 'list', type: 'terrain', values: [0] });
    expect(
      evaluateValueRef(
        {
          gamestate: 'gamestate.tiles.{tile}.terrain',
          args: { tile: 0 },
        },
        'tile',
        env,
      ),
    ).toEqual({ kind: 'scalar', value: 0 });
  });

  it('求值器：any 展开为筛选域', () => {
    const state = start([]);
    expect(evaluatePathArg({ any: true }, 'seat', valueEnv(state))).toEqual({
      kind: 'list',
      type: 'seat',
      values: [1, 2],
    });
  });
});
