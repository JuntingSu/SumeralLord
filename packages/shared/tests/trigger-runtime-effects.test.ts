// P3 效果运行时：host 能力调用、list 升格、结构 if。
import { describe, expect, it } from 'vitest';
import type { GameState, SoldierState } from '../src/game/types.js';
import type {
  ComponentNode,
  ComponentNodeObject,
  ParamValue,
  TriggerEvalContext,
  TriggerHost,
} from '../src/trigger/index.js';
import {
  evaluateConditionNode,
  evaluateValueNode,
  executeEffectList,
  executeEffectNode,
} from '../src/trigger/index.js';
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

interface Harness {
  ctx: TriggerEvalContext;
  calls: Record<string, unknown[][]>;
}

function makeHarness(state: GameState = makeState()): Harness {
  const calls: Record<string, unknown[][]> = {};
  const record = (name: string) =>
    (...args: unknown[]): null => {
      (calls[name] ??= []).push(args);
      return null;
    };
  const host = {
    state,
    terrain: new TerrainCatalog([]),
    anchor: undefined,
    emit: record('emit'),
    markTileDirty: record('markTileDirty'),
    markForceDirty: record('markForceDirty'),
    spawn: record('spawn'),
    despawn: record('despawn'),
    updateSoldier: record('updateSoldier'),
    clearForce: record('clearForce'),
    runInsertedIntent: record('runInsertedIntent'),
    pushConsensus: record('pushConsensus'),
    pushIntentDelta: record('pushIntentDelta'),
    updateForce: record('updateForce'),
    transferControl: record('transferControl'),
    setTurnOrder: record('setTurnOrder'),
    setFog: record('setFog'),
    setTileFog: record('setTileFog'),
    setTerrainTile: record('setTerrainTile'),
    rejoin: record('rejoin'),
    showText: record('showText'),
    showChoiceText: record('showChoiceText'),
    hideText: record('hideText'),
    declareVar: record('declareVar'),
    changeVar: record('changeVar'),
    endGame: record('endGame'),
  } as unknown as TriggerHost;

  const base = {
    state,
    beforeState: makeState(),
    host,
    terrain: new TerrainCatalog([]),
    mode: 'consumer',
    cidTable: new Map(),
    triggerIds: ['t1'],
    valueCache: new Map(),
    refStack: new Set(),
  } as unknown as TriggerEvalContext;
  base.services = {
    evaluateValue: (node, ctx, expected) => evaluateValueNode(node, ctx, expected),
    evaluateCondition: (node, ctx, mode) => evaluateConditionNode(node, ctx, mode),
    executeEffects: (effects, ctx) => executeEffectList(effects, ctx),
  };
  return { ctx: base, calls };
}

function lit(value: unknown, type?: string): ParamValue {
  return type
    ? { kind: 'literal', type, value: value as never }
    : { kind: 'literal', value: value as never };
}

function node(op: string, params: Record<string, ParamValue>, slots?: Record<string, ComponentNode | ComponentNode[]>): ComponentNodeObject {
  return slots ? { op, params, slots } : { op, params };
}

describe('效果 handler', () => {
  it('spawn_soldier / update_soldier / remove_soldier', () => {
    const state = makeState();
    state.tiles[3] = { terrain: 0, soldier: soldier(1) };
    const { ctx, calls } = makeHarness(state);

    executeEffectNode(
      node('spawn_soldier', {
        tile: lit(3),
        force: lit(2),
        strength: lit(5),
        movement: lit(true),
      }),
      ctx,
    );
    expect(calls.spawn).toHaveLength(1);
    expect(calls.spawn[0][0]).toBe(3);
    expect(calls.spawn[0][1]).toMatchObject({ owner: 2, strength: 5, hasMovement: true, isLinked: false });

    executeEffectNode(
      node('update_soldier', {
        tile: lit(3),
        strength: lit(5),
        owner: { kind: 'modifier', modifier: 'unchanged' },
        movement: { kind: 'modifier', modifier: 'unchanged' },
      }),
      ctx,
    );
    expect(calls.updateSoldier?.[0]).toEqual([3, { strength: 5 }]);

    executeEffectNode(node('remove_soldier', { tile: lit(3) }), ctx);
    expect(calls.despawn?.[0]).toEqual([3]);
  });

  it('list 升格：标量参数收到列表时逐项执行', () => {
    const { ctx, calls } = makeHarness();
    executeEffectNode(
      node('spawn_soldier', {
        tile: lit(3),
        force: lit([1, 2]),
        strength: lit(1),
        movement: lit(false),
      }),
      ctx,
    );
    expect(calls.spawn).toHaveLength(2);
    expect(calls.spawn.map((call) => (call[1] as SoldierState).owner)).toEqual([1, 2]);
  });

  it('set_turn_order / set_fog / set_tile_fog', () => {
    const { ctx, calls } = makeHarness();
    executeEffectNode(
      node('set_turn_order', { order: lit([2, 1], 'List<seat>') }),
      ctx,
    );
    expect(calls.setTurnOrder?.[0]).toEqual([[2, 1]]);

    executeEffectNode(
      node('set_fog', {
        enabled: { kind: 'modifier', modifier: 'flipped' },
        reveal: lit([1], 'List<tile>'),
        hide: lit([], 'List<tile>'),
      }),
      ctx,
    );
    expect(calls.setFog?.[0]).toEqual([{ enabled: true, reveal: [1], hide: [] }]);

    executeEffectNode(node('set_tile_fog', { tile: lit(4), mode: lit('open') }), ctx);
    expect(calls.setTileFog?.[0]).toEqual([4, 'open']);
  });

  it('文本 / 变量 / 结束对局 / 插入意图', () => {
    const { ctx, calls } = makeHarness();
    executeEffectNode(
      node('show_text', {
        text_id: lit('t'),
        text: lit('hello'),
        placement: lit(2, 'position'),
      }),
      ctx,
    );
    expect(calls.showText?.[0]).toEqual([
      { textId: 't', text: 'hello', placement: { kind: 'position', position: 2 } },
    ]);

    executeEffectNode(
      node('show_choice_text', {
        text_id: lit('c'),
        text: lit('choose'),
        placement: lit(3, 'tile'),
        options: lit(['A', 'B'], 'List<string>'),
      }),
      ctx,
    );
    expect(calls.showChoiceText?.[0]).toEqual([
      {
        textId: 'c',
        text: 'choose',
        placement: { kind: 'tile', tile: 3 },
        options: ['A', 'B'],
      },
    ]);

    executeEffectNode(node('hide_text', { text_id: lit('t') }), ctx);
    executeEffectNode(node('declare', { var_id: lit('v'), init: lit(3) }), ctx);
    executeEffectNode(
      node('change', { var_id: lit('v'), operator: lit('+'), param: lit(2) }),
      ctx,
    );
    executeEffectNode(node('end_game', { winning_team: lit(1) }), ctx);
    executeEffectNode(
      node('insert_move_intent', { force: lit(1), from: lit(0), to: lit(1) }),
      ctx,
    );

    expect(calls.hideText?.[0]).toEqual(['t']);
    expect(calls.declareVar?.[0]).toEqual(['v', 3]);
    expect(calls.changeVar?.[0]).toEqual(['v', '+', 2]);
    expect(calls.endGame?.[0]).toEqual([1]);
    expect(calls.runInsertedIntent?.[0]).toEqual([{ kind: 'move', force: 1, from: 0, to: 1 }]);
  });

  it('结构 if 只执行选中分支', () => {
    const { ctx, calls } = makeHarness();
    const spawn = node('spawn_soldier', {
      tile: lit(3),
      force: lit(1),
      strength: lit(1),
      movement: lit(false),
    });
    const remove = node('remove_soldier', { tile: lit(3) });
    executeEffectNode(
      node('if', { test: lit(true) }, { then: [spawn], else: [remove] }),
      ctx,
    );
    expect(calls.spawn).toHaveLength(1);
    expect(calls.despawn).toBeUndefined();
  });
});
