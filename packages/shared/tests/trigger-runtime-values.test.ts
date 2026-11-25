// P3 值运行时：状态值、引用、条件值、列表、as_* 与参数组合。
import { describe, expect, it } from 'vitest';
import type { GameState } from '../src/game/types.js';
import type { ComponentNodeObject, ConditionResult, LiteralValue, TriggerEvalContext } from '../src/trigger/index.js';
import { evaluateValueNode } from '../src/trigger/runtime/values.js';
import { forEachCombination, resolveParams } from '../src/trigger/runtime/resolve.js';
import { allComponents } from '../src/trigger/index.js';
import { TerrainCatalog } from '../src/terrain-catalog.js';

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
      numberVars: { v: 7 },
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

function makeContext(overrides: Partial<TriggerEvalContext> = {}): TriggerEvalContext {
  const state = makeState();
  const beforeState = { ...makeState(), turn: 2 };
  const conditionResult: ConditionResult = { bool: false };
  const ctx: TriggerEvalContext = {
    state,
    beforeState,
    host: null as never,
    terrain: new TerrainCatalog([]),
    mode: 'consumer',
    cidTable: new Map([['v1', { op: 'current_player', params: {} }]]),
    triggerIds: ['t1'],
    services: {
      evaluateValue: (node, inner, expected) => evaluateValueNode(node, inner, expected),
      evaluateCondition: () => conditionResult,
      executeEffects: () => undefined,
    },
    valueCache: new Map(),
    refStack: new Set(),
    ...overrides,
  };
  return ctx;
}

function valueNode(op: string, params: Record<string, never> = {}): ComponentNodeObject {
  return { op, params };
}

describe('值组件运行时', () => {
  it('current_player / next_after_player / variable_value', () => {
    const ctx = makeContext();
    expect(evaluateValueNode(valueNode('current_player'), ctx)).toEqual({ ok: true, value: 1 });
    expect(evaluateValueNode(valueNode('next_after_player'), ctx)).toEqual({ ok: true, value: 2 });
    expect(
      evaluateValueNode(
        { op: 'variable_value', params: { var_id: { kind: 'literal', value: 'v' } } },
        ctx,
      ),
    ).toEqual({ ok: true, value: 7 });
  });

  it('state_value 当前态 / 前态 / 路径参数', () => {
    const ctx = makeContext();
    expect(
      evaluateValueNode(
        {
          op: 'state_value',
          params: {
            path: { kind: 'literal', value: 'gamestate.turn' },
            at: { kind: 'literal', value: 'current' },
          },
        },
        ctx,
      ),
    ).toEqual({ ok: true, value: 3 });
    expect(
      evaluateValueNode(
        {
          op: 'state_value',
          params: {
            path: { kind: 'literal', value: 'gamestate.turn' },
            at: { kind: 'literal', value: 'before' },
          },
        },
        ctx,
      ),
    ).toEqual({ ok: true, value: 2 });
    expect(
      evaluateValueNode(
        {
          op: 'state_value',
          params: {
            path: { kind: 'literal', value: 'gamestate.forces.{seat}.points' },
            args: { kind: 'args', fields: { seat: { kind: 'literal', value: 2 } } },
            at: { kind: 'literal', value: 'current' },
          },
        },
        ctx,
      ),
    ).toEqual({ ok: true, value: 2 });
  });

  it('ref_value 活引用、frozen 与环保护', () => {
    const ctx = makeContext();
    expect(
      evaluateValueNode({ op: 'ref_value', params: { cid: { kind: 'literal', value: 'v1' } } }, ctx),
    ).toEqual({ ok: true, value: 1 });

    const frozen = makeContext({ frozen: new Map([['v1', { ok: true, value: 2 }]]) });
    expect(
      evaluateValueNode({ op: 'ref_value', params: { cid: { kind: 'literal', value: 'v1' } } }, frozen),
    ).toEqual({ ok: true, value: 2 });

    const cyclic = makeContext({ cidTable: new Map([['v1', { op: 'ref_value', params: { cid: { kind: 'literal', value: 'v1' } } }]]) });
    expect(
      evaluateValueNode({ op: 'ref_value', params: { cid: { kind: 'literal', value: 'v1' } } }, cyclic),
    ).toEqual({ ok: false });
  });

  it('condition_value 取 bool 或 List 投影', () => {
    const ctx = makeContext();
    const node: ComponentNodeObject = {
      op: 'condition_value',
      params: {},
      slots: { condition: { op: 'turn_start', params: { turn: { kind: 'literal', type: 'int', value: 1 } } } },
    };
    (ctx.services as unknown as { evaluateCondition: () => unknown }).evaluateCondition = () => ({ bool: true });
    expect(evaluateValueNode(node, ctx)).toEqual({ ok: true, value: true });

    (ctx.services as unknown as { evaluateCondition: () => unknown }).evaluateCondition = () => ({
      bool: true,
      list: { type: 'seat', values: [1, 2] },
    });
    expect(evaluateValueNode(node, ctx, 'List<seat>')).toEqual({ ok: true, value: [1, 2] });
  });

  it('list_value 与 as_* 转换', () => {
    const ctx = makeContext();
    expect(
      evaluateValueNode(
        { op: 'list_value', params: { items: { kind: 'literal', value: [1, 2] } } },
        ctx,
      ),
    ).toEqual({ ok: true, value: [1, 2] });

    const asTile: ComponentNodeObject = { op: 'as_tile', params: { source: { kind: 'literal', value: 19 } } };
    expect(evaluateValueNode(asTile, ctx)).toEqual({ ok: true, value: 19 });
    expect(
      evaluateValueNode({ op: 'as_tile', params: { source: { kind: 'literal', value: 20 } } }, ctx),
    ).toEqual({ ok: false });
    expect(
      evaluateValueNode({ op: 'as_seat', params: { source: { kind: 'literal', value: 2 } } }, ctx),
    ).toEqual({ ok: true, value: 2 });
  });
});

describe('参数组合', () => {
  it('标量参数收到列表时逐项展开', () => {
    const ctx = makeContext();
    const spawn = allComponents().find((def) => def.family === 'effect' && def.op === 'spawn_soldier');
    if (!spawn) throw new Error('missing spawn_soldier');
    const node: ComponentNodeObject = {
      op: 'spawn_soldier',
      params: {
        tile: { kind: 'literal', value: 0 },
        force: { kind: 'literal', value: [1, 2] },
        strength: { kind: 'literal', value: 1 },
        movement: { kind: 'literal', value: false },
      },
    };
    const resolved = resolveParams(spawn, node, ctx);
    const forces: unknown[] = [];
    forEachCombination(resolved, (params) => {
      forces.push(params.force.kind === 'value' ? params.force.value : null);
    });
    expect(forces).toEqual([1, 2]);
  });

  it('空列表不产生组合', () => {
    const ctx = makeContext();
    const spawn = allComponents().find((def) => def.family === 'effect' && def.op === 'spawn_soldier');
    if (!spawn) throw new Error('missing spawn_soldier');
    const resolved = resolveParams(
      spawn,
      {
        op: 'spawn_soldier',
        params: {
          tile: { kind: 'literal', value: 0 },
          force: { kind: 'literal', value: [] },
          strength: { kind: 'literal', value: 1 },
          movement: { kind: 'literal', value: false },
        },
      },
      ctx,
    );
    let count = 0;
    forEachCombination(resolved, () => {
      count += 1;
    });
    expect(count).toBe(0);
  });

  it('self_tile：返回地形实例本格；无锚点为空值', () => {
    expect(evaluateValueNode(valueNode('self_tile'), makeContext({ selfTile: 12 }))).toEqual({
      ok: true,
      value: 12,
    });
    expect(evaluateValueNode(valueNode('self_tile'), makeContext())).toEqual({ ok: false });
  });

  it('relative_tile：显式锚点 + 偏移；越界为空值', () => {
    const ctx = makeContext();
    const relative = (anchor: number, dqr: LiteralValue) => ({
      op: 'relative_tile',
      params: {
        anchor: { kind: 'literal' as const, type: 'tile' as const, value: anchor },
        dqr: { kind: 'literal' as const, type: 'relativeTile' as const, value: dqr },
      },
    });
    expect(evaluateValueNode(relative(0, { q: 0, r: 0 }), ctx)).toEqual({ ok: true, value: 0 });
    expect(evaluateValueNode(relative(0, { q: 1, r: 0 }), ctx)).toEqual({ ok: true, value: 1 });
    expect(evaluateValueNode(relative(0, { q: 1, r: 1 }), ctx)).toEqual({ ok: true, value: 6 });
    expect(evaluateValueNode(relative(7, { q: -1, r: 0 }), ctx)).toEqual({ ok: true, value: 6 });
    // 行越界、非滚筒列越界、非法锚点 → 空值
    expect(evaluateValueNode(relative(0, { q: -1, r: 0 }), ctx)).toEqual({ ok: false });
    expect(evaluateValueNode(relative(0, { q: 0, r: 9 }), ctx)).toEqual({ ok: false });
    expect(evaluateValueNode(relative(99, { q: 0, r: 0 }), ctx)).toEqual({ ok: false });
  });

  it('relative_tile：滚筒地图列越界按列环绕', () => {
    const state = { ...makeState(), cylindrical: true };
    const ctx = makeContext({ state });
    const node = {
      op: 'relative_tile',
      params: {
        anchor: { kind: 'literal' as const, type: 'tile' as const, value: 0 },
        dqr: { kind: 'literal' as const, type: 'relativeTile' as const, value: { q: -1, r: 0 } },
      },
    };
    expect(evaluateValueNode(node, ctx)).toEqual({ ok: true, value: 4 });
  });

  it('relative_tile：偏移列表经 list 升格产出多地块', () => {
    const ctx = makeContext();
    const node = {
      op: 'relative_tile',
      params: {
        anchor: { kind: 'literal' as const, type: 'tile' as const, value: 0 },
        dqr: {
          kind: 'literal' as const,
          type: 'List<relativeTile>' as const,
          value: [
            { q: 0, r: 0 },
            { q: 1, r: 0 },
            { q: 9, r: 9 },
          ],
        },
      },
    };
    expect(evaluateValueNode(node, ctx)).toEqual({ ok: true, value: [0, 1] });
  });
});
