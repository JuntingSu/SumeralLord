// P3 事务循环：初始化回合、动作 delta、状态监听边沿、延时到期。
import { describe, expect, it } from 'vitest';
import type { GameEvent, GameState, SoldierState } from '../src/game/types.js';
import type { TriggerDeltaV4, TriggerDefV4 } from '../src/trigger/index.js';
import { compileTrigger } from '../src/trigger/index.js';
import { runTriggerTransaction } from '../src/trigger/runtime/engine.js';
import type { TriggerExecutorV4 } from '../src/trigger/runtime/engine.js';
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

function zeroDelta(state: GameState): TriggerDeltaV4 {
  return { before: state, after: state, tiles: [], forces: [] };
}

function makeExecutor(state: GameState): { executor: TriggerExecutorV4; calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    executor: {
      execute(trigger) {
        calls.push(trigger.source.id);
        return zeroDelta(state);
      },
      takeIntentDeltas() {
        return [];
      },
    },
  };
}

function openingTrigger(): TriggerDefV4 {
  return {
    id: 'opening',
    when: { op: 'turn_start', params: { turn: { kind: 'literal', type: 'int', value: 1 } } },
    effects: [
      {
        op: 'show_text',
        params: {
          text_id: { kind: 'literal', value: 't' },
          text: { kind: 'literal', value: 'hello' },
          placement: { kind: 'literal', type: 'position', value: 2 },
        },
      },
    ],
  };
}

describe('事务循环', () => {
  it('init 注入 TURN_START(1) 并触发 turn_start', () => {
    const state = makeState();
    const { executor, calls } = makeExecutor(state);
    const trigger = compileTrigger(openingTrigger());
    const chain: GameEvent[] = [];
    runTriggerTransaction({
      state,
      chain,
      intentDelta: zeroDelta(state),
      beforeState: state,
      human: true,
      executor,
      triggers: [trigger],
      terrain: new TerrainCatalog([]),
      transitionCursor: { turn: 1, seat: 1, phase: 'PREPARE' },
      init: true,
    });
    expect(calls).toEqual(['opening']);
    expect(state.triggerRuntime?.firedCounts.opening).toBe(1);
    expect(chain).toContainEqual({ level: 5, kind: 'TRIGGER_FIRE', triggerId: 'opening' });
  });

  it('动作 delta 驱动 tile_owner_changed', () => {
    const state = makeState();
    const before = makeState();
    before.tiles[3] = { terrain: 0, soldier: soldier(1) };
    state.tiles[3] = { terrain: 0, soldier: soldier(2) };
    const delta: TriggerDeltaV4 = {
      before,
      after: state,
      tiles: [{ index: 3, before: before.tiles[3], after: state.tiles[3] }],
      forces: [],
    };
    const trigger = compileTrigger({
      id: 'claim',
      when: {
        op: 'tile_owner_changed',
        params: {
          tile: { kind: 'literal', type: 'tile', value: 3 },
          from: { kind: 'literal', type: 'owner', value: 1 },
          to: { kind: 'literal', type: 'owner', value: 2 },
        },
      },
      effects: [],
    });
    const { executor, calls } = makeExecutor(state);
    runTriggerTransaction({
      state,
      chain: [],
      intentDelta: delta,
      beforeState: before,
      human: true,
      executor,
      triggers: [trigger],
      terrain: new TerrainCatalog([]),
      transitionCursor: { turn: 3, seat: 1, phase: 'ACTION' },
    });
    expect(calls).toEqual(['claim']);
  });

  it('状态监听只在 false → true 时触发', () => {
    const state = makeState();
    const trigger = compileTrigger({
      id: 'turn3',
      when: {
        op: 'state_assert',
        params: {
          path: { kind: 'literal', value: 'gamestate.turn' },
          cmp: { kind: 'literal', value: '=' },
          value: { kind: 'literal', value: 3 },
        },
      },
      effects: [],
    });
    const { executor, calls } = makeExecutor(state);
    const input = {
      state,
      chain: [] as GameEvent[],
      intentDelta: zeroDelta(state),
      beforeState: state,
      human: true,
      executor,
      triggers: [trigger],
      terrain: new TerrainCatalog([]),
      transitionCursor: { turn: 3, seat: 1, phase: 'ACTION' as const },
    };
    runTriggerTransaction(input);
    runTriggerTransaction({ ...input, chain: [] });
    expect(calls).toEqual(['turn3']);
    expect(state.triggerRuntime?.firedCounts.turn3).toBe(1);
  });

  it('延时按 intent 排期并在到期事务执行', () => {
    const state = makeState();
    const trigger = compileTrigger({
      ...openingTrigger(),
      delay: { amount: 1, unit: 'intent' },
    });
    const { executor, calls } = makeExecutor(state);
    const base = {
      state,
      chain: [] as GameEvent[],
      intentDelta: zeroDelta(state),
      beforeState: state,
      human: true,
      executor,
      triggers: [trigger],
      terrain: new TerrainCatalog([]),
      transitionCursor: { turn: 1, seat: 1, phase: 'PREPARE' as const },
    };

    runTriggerTransaction({ ...base, chain: [], init: true });
    expect(calls).toEqual([]);
    expect(state.triggerRuntime?.pending).toHaveLength(1);

    runTriggerTransaction({ ...base, chain: [] });
    expect(calls).toEqual(['opening']);
    expect(state.triggerRuntime?.pending).toHaveLength(0);
  });
});
