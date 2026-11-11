// 触发器值组件：校验、列表/嵌套参数、引用值与运行时求值。
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TIME,
  EMPTY,
  MOUNTAIN,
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
  TriggerAssertFilter,
  TriggerDef,
  TriggerParamRef,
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

describe('条件列表值', () => {
  const asRef = (value: Record<string, unknown>) => value as unknown as TriggerParamRef;

  const terrainAssert = (terrain: number): { assert: TriggerAssertFilter } =>
    asRef({
      assert: {
        path: 'gamestate.tiles.{tile}.terrain',
        cmp: '=',
        value: terrain,
        args: { tile: { any: true } },
      },
    }) as { assert: TriggerAssertFilter };

  const fogTrigger = (reveal: TriggerParamRef): TriggerDef => ({
    id: 'fog',
    when: turnStart,
    effects: [{ op: 'set_fog', enabled: true, reveal: [], hide: [], refs: { reveal } }],
  });

  it('校验：效果参数、断言 args、列表元素均可使用', () => {
    const effectTrig = fogTrigger(terrainAssert(PLAIN));
    expect(validateMapData(mapWithTriggers([effectTrig]))).toBe(true);

    const listTrig: TriggerDef = {
      id: 'list',
      when: turnStart,
      effects: [
        { op: 'remove_soldier', tile: 0, refs: { tile: { list: [terrainAssert(PLAIN)] } } },
      ],
    };
    expect(validateMapData(mapWithTriggers([listTrig]))).toBe(true);

    const condTrig: TriggerDef = {
      id: 'cond',
      when: {
        op: 'state_assert',
        cid: 'f',
        path: 'gamestate.tiles.{tile}.soldier.strength',
        cmp: '>',
        value: 0,
        args: { tile: terrainAssert(PLAIN) },
      },
      effects: [{ op: 'remove_soldier', tile: 0, refs: { tile: { ref: 'f' } } }],
    };
    expect(validateMapData(mapWithTriggers([condTrig]))).toBe(true);
  });

  it('校验：拒绝无参数路径、无筛选参数、changed、标量槽与类型不匹配', () => {
    const bad = (ref: TriggerParamRef) =>
      expect(validateMapData(mapWithTriggers([fogTrigger(ref)]))).toBe(false);

    bad(asRef({ assert: { path: 'gamestate.turn', cmp: '=', value: 1, args: {} } }));
    bad(
      asRef({
        assert: {
          path: 'gamestate.tiles.{tile}.terrain',
          cmp: '=',
          value: PLAIN,
          args: { tile: 0 },
        },
      }),
    );
    bad(
      asRef({
        assert: {
          path: 'gamestate.tiles.{tile}.terrain',
          cmp: 'changed',
          value: PLAIN,
          args: { tile: { any: true } },
        },
      }),
    );
    bad(
      asRef({
        assert: {
          path: 'gamestate.tiles.{tile}.terrain',
          cmp: '=',
          value: '山地',
          args: { tile: { any: true } },
        },
      }),
    );
    // 筛选参数产出 seat 列表，放进 tileList 槽
    bad(
      asRef({
        assert: {
          path: 'gamestate.forces.{seat}.alive',
          cmp: '=',
          value: true,
          args: { seat: { any: true } },
        },
      }),
    );

    // 标量参数槽不能放条件列表值
    const scalarTrig: TriggerDef = {
      id: 'scalar',
      when: turnStart,
      effects: [
        {
          op: 'spawn_soldier',
          tile: 0,
          force: 1,
          strength: 3,
          movement: true,
          refs: { strength: terrainAssert(PLAIN) },
        },
      ],
    };
    expect(validateMapData(mapWithTriggers([scalarTrig]))).toBe(false);
  });

  it('校验：接受 value_ref，拒绝非法 value_ref 与超深嵌套', () => {
    const valueRefTrig = fogTrigger(
      asRef({
        assert: {
          path: 'gamestate.tiles.{tile}.terrain',
          cmp: '=',
          value_ref: 'gamestate.turn',
          args: { tile: { any: true } },
        },
      }),
    );
    expect(validateMapData(mapWithTriggers([valueRefTrig]))).toBe(true);

    const badRef = fogTrigger(
      asRef({
        assert: {
          path: 'gamestate.tiles.{tile}.terrain',
          cmp: '=',
          value_ref: 'gamestate.mystery',
          args: { tile: { any: true } },
        },
      }),
    );
    expect(validateMapData(mapWithTriggers([badRef]))).toBe(false);

    let nested: unknown = { any: true };
    for (let i = 0; i < 6; i++) {
      nested = {
        assert: {
          path: 'gamestate.tiles.{tile}.terrain',
          cmp: '=',
          value: PLAIN,
          args: { tile: nested },
        },
      };
    }
    const deep = fogTrigger(nested as TriggerParamRef);
    expect(validateMapData(mapWithTriggers([deep]))).toBe(false);
  });

  it('运行时：按状态断言筛选地块', () => {
    const state = start([], {
      0: [MOUNTAIN, EMPTY, 0],
      1: [PLAIN, 1, 1],
      2: [MOUNTAIN, EMPTY, 0],
    });
    const env = valueEnv(state);

    expect(evaluateValueRef(terrainAssert(MOUNTAIN), 'tile', env)).toEqual({
      kind: 'list',
      type: 'tile',
      values: [0, 2],
    });
    expect(evaluateValueRef(terrainAssert(5), 'tile', env)).toEqual({
      kind: 'list',
      type: 'tile',
      values: [],
    });
  });

  it('运行时：数值比较、列表嵌套与路径参数', () => {
    const state = start([], {
      0: [PLAIN, 1, 2],
      1: [PLAIN, 1, 1],
      2: [PLAIN, 2, 1],
    });
    const env = valueEnv(state);
    const strengthOverOne = asRef({
      assert: {
        path: 'gamestate.tiles.{tile}.soldier.strength',
        cmp: '>',
        value: 1,
        args: { tile: { any: true } },
      },
    });

    expect(evaluateValueRef(strengthOverOne, 'tile', env)).toEqual({
      kind: 'list',
      type: 'tile',
      values: [0],
    });
    expect(evaluateValueRef({ list: [strengthOverOne] }, 'tile', env)).toEqual({
      kind: 'list',
      type: 'tile',
      values: [0],
    });
    expect(
      evaluatePathArg(
        {
          gamestate: 'gamestate.tiles.{tile}.terrain',
          args: { tile: terrainAssert(MOUNTAIN) },
        },
        'tile',
        env,
      ),
    ).toEqual({ kind: 'list', type: 'terrain', values: [] });

    const mountainState = start([], { 0: [MOUNTAIN, EMPTY, 0] });
    expect(
      evaluatePathArg(
        {
          gamestate: 'gamestate.tiles.{tile}.terrain',
          args: { tile: terrainAssert(MOUNTAIN) },
        },
        'tile',
        valueEnv(mountainState),
      ),
    ).toEqual({ kind: 'list', type: 'terrain', values: [MOUNTAIN] });
  });

  it('运行时：value_ref 作为预期值', () => {
    const state = start([], {
      0: [PLAIN, 1, 2],
      1: [PLAIN, 1, 1],
      2: [PLAIN, 2, 1],
    });
    const ref = asRef({
      assert: {
        path: 'gamestate.tiles.{tile}.soldier.strength',
        cmp: '=',
        value_ref: 'gamestate.turn',
        args: { tile: { any: true } },
      },
    });
    expect(evaluateValueRef(ref, 'tile', valueEnv(state))).toEqual({
      kind: 'list',
      type: 'tile',
      values: [1, 2],
    });
  });

  it('运行时：效果参数引用条件列表值', () => {
    const state = start([fogTrigger(terrainAssert(MOUNTAIN))], {
      0: [MOUNTAIN, EMPTY, 0],
      1: [PLAIN, 1, 2],
      2: [MOUNTAIN, EMPTY, 0],
    });
    expect(state.fogOverrides?.revealed).toEqual([0, 2]);
  });
});
