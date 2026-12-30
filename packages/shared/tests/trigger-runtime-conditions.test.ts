// P3 条件运行时：transition/delta/fired、结构双投影、state_assert 与 Any 量词。
import { describe, expect, it } from 'vitest';
import type { GameState, SoldierState } from '../src/game/types.js';
import type {
  ComponentNode,
  ParamValue,
  TriggerDeltaV4,
  TriggerEvalContext,
} from '../src/trigger/index.js';
import { evaluateConditionNode, evaluateValueNode } from '../src/trigger/index.js';
import { TerrainCatalog } from '../src/terrain-catalog.js';

function soldier(owner: number): SoldierState {
  return { owner, strength: 1, isLinked: false, hasMovement: false, counter: 0 };
}

function makeState(): GameState {
  return {
    rows: 4,
    columns: 5,
    cylindrical: false,
    seed: 's',
    turn: 3,
    currentSeat: 1,
    phase: 'ACTION',
    forces: [
      { seat: 1, team: 1, name: 'A', flag: 1, playerId: 1, isAI: false, computer: 255, exists: true, alive: true, points: 4 },
      { seat: 2, team: 2, name: 'B', flag: 2, playerId: null, isAI: true, computer: 255, exists: true, alive: true, points: 2 },
    ],
    tiles: Array.from({ length: 20 }, () => ({ terrain: 0, soldier: null })),
    timeSettings: { stepTime: 0, gameTime: 0, additionalTime: 0 },
    finished: false,
    winners: null,
    winningTeam: null,
    triggerMode: true,
    triggerRuntime: {
      schemaVersion: 4,
      firedCounts: {},
      stateWatch: {},
      pending: [],
      intentSeq: 0,
      turnSeq: 0,
      nextSerial: 0,
      transactionSeq: 0,
      lastIntentType: 'MOVE',
      visibleTexts: {},
      numberVars: {},
      choiceValues: {},
      pendingChoices: {},
    },
    controlledSeat: 1,
    humanPlayerId: 1,
    turnOrder: [1, 2],
    fogOverrides: null,
    fogMode: false,
    triggers: [],
  };
}

function makeDelta(): TriggerDeltaV4 {
  const before = makeState();
  before.tiles[3] = { terrain: 0, soldier: soldier(1) };
  before.tiles[4] = { terrain: 0, soldier: soldier(2) };
  const after = makeState();
  after.tiles[3] = { terrain: 0, soldier: soldier(2) };
  after.tiles[4] = { terrain: 0, soldier: soldier(1) };
  const forceBefore = { ...before.forces[1], alive: true };
  const forceAfter = { ...before.forces[1], alive: false };
  return {
    before,
    after,
    tiles: [
      { index: 3, before: before.tiles[3], after: after.tiles[3] },
      { index: 4, before: before.tiles[4], after: after.tiles[4] },
    ],
    forces: [{ seat: 2, before: forceBefore, after: forceAfter }],
  };
}

function makeContext(overrides: Partial<TriggerEvalContext> = {}): TriggerEvalContext {
  const base = {
    state: makeState(),
    beforeState: { ...makeState(), turn: 2 },
    host: null,
    terrain: new TerrainCatalog([]),
    mode: 'consumer',
    cidTable: new Map(),
    triggerIds: ['t1', 't2'],
    valueCache: new Map(),
    refStack: new Set(),
  } as unknown as TriggerEvalContext;
  base.services = {
    evaluateValue: (node, ctx, expected) => evaluateValueNode(node, ctx, expected),
    evaluateCondition: (node, ctx, mode) => evaluateConditionNode(node, ctx, mode),
    executeEffects: () => undefined,
  };
  return { ...base, ...overrides };
}

function node(op: string, params: Record<string, ParamValue>, slots?: Record<string, ComponentNode | ComponentNode[]>): ComponentNode {
  return slots ? { op, params, slots } : { op, params };
}

function literal(value: unknown, type?: string): ParamValue {
  return type ? { kind: 'literal', type, value: value as never } : { kind: 'literal', value: value as never };
}

/** 通配值：由 any_value 值组件产生，类型取槽位。 */
function anyValue(): ParamValue {
  return { kind: 'value', node: { op: 'any_value', params: {} } };
}

describe('叶子条件', () => {
  it('turn_start / phase_start 依赖 transition', () => {
    const ctx = makeContext({
      transition: { kind: 'TURN_START', seat: 1, phase: 'ACTION', turn: 3, eventIndex: 0 },
    });
    expect(
      evaluateConditionNode(node('turn_start', { turn: literal(3, 'int') }), ctx).bool,
    ).toBe(true);
    expect(
      evaluateConditionNode(node('turn_start', { turn: literal(2, 'int') }), ctx).bool,
    ).toBe(false);

    const phaseCtx = makeContext({
      transition: { kind: 'PHASE_START', seat: 1, phase: 'ACTION', turn: 3, eventIndex: 0 },
    });
    expect(
      evaluateConditionNode(
        node('phase_start', {
          force: anyValue(),
          phase: literal('ACTION', 'phase'),
          turn: anyValue(),
        }),
        phaseCtx,
      ).bool,
    ).toBe(true);
  });

  it('tile_owner_changed / force_gone / soldier_enter / soldier_leave 读取 delta', () => {
    const ctx = makeContext({ delta: makeDelta() });
    expect(
      evaluateConditionNode(
        node('tile_owner_changed', {
          tile: literal(3, 'tile'),
          from: literal(1, 'owner'),
          to: literal(2, 'owner'),
        }),
        ctx,
      ).bool,
    ).toBe(true);
    expect(
      evaluateConditionNode(
        node('tile_owner_changed', {
          tile: literal(3, 'tile'),
          from: literal(2, 'owner'),
          to: literal(1, 'owner'),
        }),
        ctx,
      ).bool,
    ).toBe(false);
    expect(
      evaluateConditionNode(node('force_gone', { force: literal(2, 'seat') }), ctx).bool,
    ).toBe(true);
    expect(
      evaluateConditionNode(node('soldier_enter', { tile: literal(3) }), ctx).bool,
    ).toBe(true);
    expect(
      evaluateConditionNode(node('soldier_leave', { tile: literal(3) }), ctx).bool,
    ).toBe(true);
  });

  it('trigger_fired 读取 fired 集合', () => {
    const ctx = makeContext({ fired: new Set(['t1']) });
    expect(
      evaluateConditionNode(node('trigger_fired', { trigger_id: literal('t1', 'triggerId') }), ctx)
        .bool,
    ).toBe(true);
    expect(
      evaluateConditionNode(node('trigger_fired', { trigger_id: literal('t2', 'triggerId') }), ctx)
        .bool,
    ).toBe(false);
    expect(
      evaluateConditionNode(
        node('trigger_fired', { trigger_id: anyValue() }),
        ctx,
      ).bool,
    ).toBe(true);
  });
});

describe('通配量词与列表投影', () => {
  const delta = makeDelta();

  it('producer：通配 tile 枚举域并产出 List<tile>', () => {
    const ctx = makeContext({ delta });
    const result = evaluateConditionNode(
      node('tile_owner_changed', {
        tile: anyValue(),
        from: literal(1, 'owner'),
        to: literal(2, 'owner'),
      }),
      ctx,
      'producer',
    );
    expect(result).toEqual({ bool: true, list: { type: 'tile', values: [3] } });
  });

  it('consumer：列表参数按 ∀ 展开，不产 list', () => {
    const ctx = makeContext({ delta });
    const pass = evaluateConditionNode(
      node('tile_owner_changed', {
        tile: literal([3], 'List<tile>'),
        from: literal(1, 'owner'),
        to: literal(2, 'owner'),
      }),
      ctx,
    );
    expect(pass).toEqual({ bool: true });
    const fail = evaluateConditionNode(
      node('tile_owner_changed', {
        tile: literal([3, 4], 'List<tile>'),
        from: literal(1, 'owner'),
        to: literal(2, 'owner'),
      }),
      ctx,
    );
    expect(fail.bool).toBe(false);
  });

  it('and 交集 / or 并集，不同 T 不产 list', () => {
    const ctx = makeContext({ delta });
    const first = node('tile_owner_changed', {
      tile: anyValue(),
      from: literal(1, 'owner'),
      to: literal(2, 'owner'),
    });
    const second = node('tile_owner_changed', {
      tile: anyValue(),
      from: literal(2, 'owner'),
      to: literal(1, 'owner'),
    });
    expect(evaluateConditionNode(node('and', {}, { items: [first, second] }), ctx)).toEqual({
      bool: true,
      list: { type: 'tile', values: [] },
    });
    expect(evaluateConditionNode(node('or', {}, { items: [first, second] }), ctx)).toEqual({
      bool: true,
      list: { type: 'tile', values: [3, 4] },
    });
  });
});

describe('state_assert', () => {
  it('当前值 / changed', () => {
    const ctx = makeContext();
    expect(
      evaluateConditionNode(
        node('state_assert', {
          path: literal('gamestate.turn'),
          cmp: literal('='),
          value: literal(3),
        }),
        ctx,
      ).bool,
    ).toBe(true);
    expect(
      evaluateConditionNode(
        node('state_assert', {
          path: literal('gamestate.turn'),
          cmp: literal('changed'),
        }),
        ctx,
      ).bool,
    ).toBe(true);
  });

  it('路径参数与隐式投影（列表由 gamestate 字段维度决定）', () => {
    const ctx = makeContext();
    // 具体座次：bool 判定 + 单元素列表。
    expect(
      evaluateConditionNode(
        node('state_assert', {
          path: literal('gamestate.forces.{seat}.points'),
          args: {
            kind: 'args',
            fields: { seat: literal(2, 'seat') },
          },
          cmp: literal('='),
          value: literal(2),
        }),
        ctx,
      ),
    ).toEqual({ bool: true, list: { type: 'seat', values: [2] } });

    // 任意座次：自动展开域，产出满足条件的座次列表。
    expect(
      evaluateConditionNode(
        node('state_assert', {
          path: literal('gamestate.forces.{seat}.points'),
          args: { kind: 'args', fields: { seat: anyValue() } },
          cmp: literal('='),
          value: literal(2),
        }),
        ctx,
      ),
    ).toEqual({ bool: true, list: { type: 'seat', values: [2] } });

    // 无可量化维度的路径只产 bool。
    expect(
      evaluateConditionNode(
        node('state_assert', {
          path: literal('gamestate.turn'),
          cmp: literal('='),
          value: literal(3),
        }),
        ctx,
      ),
    ).toEqual({ bool: true });
  });
});

describe('not 的上下文覆盖', () => {
  it('缺少 transition 时不把无法求值取反', () => {
    const ctx = makeContext();
    const inner = node('turn_start', { turn: anyValue() });
    const notNode = node('not', {}, { item: inner });
    expect(evaluateConditionNode(notNode, ctx).bool).toBe(false);
  });
});
