// P3 端到端：v4 fixture 通过 initState/applyIntent 驱动真实 reducer 与 host。
import { describe, expect, it } from 'vitest';
import type { MapFullData, TriggerDefV4 } from '../src/index.js';
import { applyIntent, initState } from '../src/index.js';
import { CITY, makeMap, PLAIN } from './helpers.js';

function mapWithTriggers(
  triggers: TriggerDefV4[],
  tiles: Record<number, [number, number, number]> = { 11: [PLAIN, 1, 1] },
): MapFullData {
  const map = makeMap({ tiles });
  return { ...map, trigger_schema_version: 4, triggers };
}

function init(triggers: TriggerDefV4[], tiles?: Record<number, [number, number, number]>) {
  return initMap(mapWithTriggers(triggers, tiles));
}

function initMap(map: MapFullData) {
  return initState({
    map,
    seatAssignments: [
      { seat: 1, playerId: 1, isAI: false },
      { seat: 2, playerId: null, isAI: true },
    ],
    seed: 's',
    timeSettings: { stepTime: 0, gameTime: 0, additionalTime: 0 },
    triggerMode: true,
    controlledSeat: 1,
    humanPlayerId: 1,
  });
}

function moveIntent(from: number, to: number) {
  return {
    actor: { kind: 'PLAYER' as const, seat: 1 },
    intent: { intentType: 'MOVE' as const, from, to },
  };
}

function textEffect(textId: string, text: string): TriggerDefV4['effects'][number] {
  return {
    op: 'show_text',
    params: {
      text_id: { kind: 'literal', value: textId },
      text: { kind: 'literal', value: text },
      placement: { kind: 'literal', type: 'position', value: 2 },
    },
  };
}

function spawnEffect(tile: number, strength: number): TriggerDefV4['effects'][number] {
  return {
    op: 'spawn_soldier',
    params: {
      tile: { kind: 'literal', value: tile },
      force: { kind: 'value', node: { op: 'current_player', params: {} } },
      strength: { kind: 'literal', value: strength },
      movement: { kind: 'literal', value: false },
    },
  };
}

describe('v4 触发器端到端', () => {
  it('init 的 turn_start 显示文本并生成兵', () => {
    const { state, chain } = init([
      {
        id: 'opening',
        when: {
          op: 'turn_start',
          params: { turn: { kind: 'literal', type: 'int', value: 1 } },
        },
        effects: [textEffect('opening_text', '欢迎'), spawnEffect(5, 3)],
      },
    ]);

    expect(chain).toContainEqual({ level: 5, kind: 'TRIGGER_FIRE', triggerId: 'opening' });
    expect(chain).toContainEqual({
      level: 5,
      kind: 'TRIGGER_TEXT_SHOW',
      textId: 'opening_text',
      text: '欢迎',
      placement: { kind: 'screen', position: 'top-right' },
    });
    expect(state.tiles[5].soldier).toMatchObject({ owner: 1, strength: 3, isLinked: false });
    expect(state.triggerRuntime?.firedCounts.opening).toBe(1);
  });

  it('移动意图的 tile_owner_changed 触发连锁效果', () => {
    const { state } = init([
      {
        id: 'claim',
        when: {
          op: 'tile_owner_changed',
          params: {
            tile: { kind: 'literal', type: 'tile', value: 12 },
            from: { kind: 'literal', type: 'owner', value: null },
            to: { kind: 'literal', type: 'owner', value: 1 },
          },
        },
        effects: [textEffect('claim_text', '占领'), spawnEffect(12, 2)],
      },
    ]);

    const result = applyIntent(state, moveIntent(11, 12));
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.state.tiles[12].soldier).toMatchObject({ owner: 1, strength: 2 });
    expect(result.chain).toContainEqual({ level: 5, kind: 'TRIGGER_FIRE', triggerId: 'claim' });
    expect(result.state.triggerRuntime?.firedCounts.claim).toBe(1);
  });

  it('选项文本阻塞并可通过 CHOOSE_TEXT 选择', () => {
    const { state } = init([
      {
        id: 'choice',
        when: {
          op: 'turn_start',
          params: { turn: { kind: 'literal', type: 'int', value: 1 } },
        },
        effects: [
          {
            op: 'show_choice_text',
            params: {
              text_id: { kind: 'literal', value: 'choice' },
              text: { kind: 'literal', value: '选一个' },
              placement: { kind: 'literal', type: 'position', value: 5 },
              options: { kind: 'literal', type: 'List<string>', value: ['A', 'B'] },
            },
          },
        ],
      },
    ]);

    expect(state.triggerRuntime?.pendingChoices?.choice).toBe(2);
    const blocked = applyIntent(state, moveIntent(11, 12));
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.reason).toBe('PENDING_CHOICE');

    const chosen = applyIntent(state, {
      actor: { kind: 'PLAYER', seat: 1 },
      intent: { intentType: 'CHOOSE_TEXT', textId: 'choice', index: 1 },
    });
    expect(chosen.ok).toBe(true);
    if (!chosen.ok) return;
    expect(chosen.state.triggerRuntime?.choiceValues?.choice).toBe(1);
    expect(chosen.state.triggerRuntime?.pendingChoices?.choice).toBeUndefined();
  });

  it('延时触发器在下一个 intent 到期执行', () => {
    const { state } = init([
      {
        id: 'delayed',
        when: {
          op: 'turn_start',
          params: { turn: { kind: 'literal', type: 'int', value: 1 } },
        },
        delay: { amount: 1, unit: 'intent' },
        effects: [textEffect('delayed_text', '延迟')],
      },
    ]);

    expect(state.triggerRuntime?.pending).toHaveLength(1);
    const result = applyIntent(state, moveIntent(11, 12));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.chain).toContainEqual({ level: 5, kind: 'TRIGGER_FIRE', triggerId: 'delayed' });
    expect(result.state.triggerRuntime?.pending).toHaveLength(0);
  });

  it('纯状态触发器只在边沿触发一次', () => {
    const { state, chain } = init([
      {
        id: 'watch',
        when: {
          op: 'state_assert',
          params: {
            path: { kind: 'literal', value: 'gamestate.turn' },
            cmp: { kind: 'literal', value: '=' },
            value: { kind: 'literal', value: 1 },
          },
        },
        effects: [textEffect('watch_text', '回合 1')],
      },
    ]);

    expect(chain).toContainEqual({ level: 5, kind: 'TRIGGER_FIRE', triggerId: 'watch' });
    const result = applyIntent(state, moveIntent(11, 12));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.state.triggerRuntime?.firedCounts.watch).toBe(1);
  });

  it('set_terrain 与据点逻辑可用（CITY 地块）', () => {
    const { state } = init(
      [
        {
          id: 'fortify',
          when: {
            op: 'turn_start',
            params: { turn: { kind: 'literal', type: 'int', value: 1 } },
          },
          effects: [
            {
              op: 'set_terrain',
              params: {
                tile: { kind: 'literal', value: 5 },
                terrain: { kind: 'literal', value: CITY },
              },
            },
          ],
        },
      ],
      { 5: [PLAIN, 1, 2], 11: [PLAIN, 1, 1] },
    );

    expect(state.tiles[5].terrain).toBe(CITY);
  });

  it('CP1：地图触发器保存/重载后开局结果一致', () => {
    const def: TriggerDefV4 = {
      id: 'cp1_turn_start',
      priority: 0,
      once: true,
      when: {
        op: 'turn_start',
        params: { turn: { kind: 'literal', type: 'int', value: 1 } },
      },
      effects: [
        {
          op: 'spawn_soldier',
          params: {
            tile: { kind: 'literal', type: 'tile', value: 5 },
            force: { kind: 'literal', type: 'seat', value: 1 },
            strength: { kind: 'literal', type: 'int', value: 2 },
            movement: { kind: 'literal', type: 'bool', value: false },
          },
        },
      ],
    };
    const map = mapWithTriggers([def]);
    const reloaded = JSON.parse(JSON.stringify(map)) as MapFullData;

    const first = initMap(map);
    const second = initMap(reloaded);

    for (const run of [first, second]) {
      expect(run.chain).toContainEqual({
        level: 5,
        kind: 'TRIGGER_FIRE',
        triggerId: 'cp1_turn_start',
      });
      expect(run.state.tiles[5].soldier).toMatchObject({ owner: 1, strength: 2 });
      expect(run.state.triggerRuntime?.firedCounts.cp1_turn_start).toBe(1);
    }
    expect(second.state.tiles[5].soldier).toEqual(first.state.tiles[5].soldier);
  });

  it('CP1 负向：旧版 trigger_schema_version 拒绝开局', () => {
    const map = {
      ...mapWithTriggers([
        {
          id: 'legacy',
          when: { op: 'turn_start', params: { turn: { kind: 'literal', type: 'int', value: 1 } } },
          effects: [],
        },
      ]),
      trigger_schema_version: 2,
    } as unknown as MapFullData;
    expect(() => initMap(map)).toThrow(/旧版触发器/);
  });
});
