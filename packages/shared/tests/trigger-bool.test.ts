// 触发器的 bool 值引用（A/B）与 if 条件/效果分支。
import { describe, expect, it } from 'vitest';
import { initState, validateMapData } from '../src/index.js';
import type { GameState, MapFullData, TriggerDef } from '../src/index.js';
import { DEFAULT_TIME, PLAIN, assignments, makeMap } from './helpers.js';

const THREE_PLAYERS = [
  { seat: 1, team: 1, name: '红方' },
  { seat: 2, team: 2, name: '蓝方' },
  { seat: 3, team: 3, name: '绿方' },
];

function start(
  triggers: TriggerDef[],
  tiles: Record<number, [number, number, number]> = { 0: [PLAIN, 1, 1] },
): GameState {
  const map: MapFullData = {
    ...makeMap({ rows: 3, columns: 3, players: THREE_PLAYERS, tiles }),
    trigger_schema_version: 2,
    triggers,
  };
  return initState({
    map,
    seatAssignments: assignments(
      { seat: 1, playerId: 1 },
      { seat: 2, playerId: 2 },
      { seat: 3, playerId: 3 },
    ),
    timeSettings: DEFAULT_TIME,
    seed: 'bool-seed',
    triggerMode: true,
    controlledSeat: 1,
    humanPlayerId: 1,
  }).state;
}

const turnIsOne: Extract<TriggerDef['when'], { op: 'state_assert' }> = {
  op: 'state_assert',
  cid: 'c1',
  path: 'gamestate.turn',
  cmp: '=',
  value: 1,
};

const fogEnabled = (enabled: boolean): Extract<TriggerDef['effects'][number], { op: 'set_fog' }> => ({
  op: 'set_fog',
  enabled,
  reveal: [],
  hide: [],
});

describe('bool 值组件', () => {
  it('A：效果参数引用条件 cid 的 pass', () => {
    const state = start([
      {
        id: 'ref-bool',
        when: { op: 'and', items: [{ op: 'turn_start', turn: 1 }, turnIsOne] },
        effects: [
          {
            op: 'set_fog',
            enabled: true,
            reveal: [],
            hide: [],
            refs: { enabled: { ref_bool: 'c1' } },
          },
        ],
      },
    ]);
    expect(state.fogOverrides?.enabled).toBe(true);
  });

  it('B：内联条件表达式作为 bool 参数', () => {
    const state = start([
      {
        id: 'inline-bool',
        when: { op: 'turn_start', turn: 1 },
        effects: [
          {
            op: 'set_fog',
            enabled: false,
            reveal: [],
            hide: [],
            refs: {
              enabled: {
                condition: {
                  op: 'and',
                  items: [
                    { op: 'state_assert', path: 'gamestate.turn', cmp: '=', value: 1 },
                    {
                      op: 'not',
                      item: { op: 'state_assert', path: 'gamestate.finished', cmp: '=', value: true },
                    },
                  ],
                },
              },
            },
          },
        ],
      },
    ]);
    expect(state.fogOverrides?.enabled).toBe(true);
  });

  it('B：内联条件内部可以引用已有 cid', () => {
    const state = start([
      {
        id: 'inline-ref',
        when: { op: 'and', items: [{ op: 'turn_start', turn: 1 }, turnIsOne] },
        effects: [
          {
            op: 'set_fog',
            enabled: false,
            reveal: [],
            hide: [],
            refs: {
              enabled: {
                condition: {
                  op: 'if',
                  test: false,
                  refs: { test: { ref_bool: 'c1' } },
                  then: { op: 'state_assert', path: 'gamestate.turn', cmp: '=', value: 1 },
                  else: { op: 'state_assert', path: 'gamestate.turn', cmp: '=', value: 99 },
                },
              },
            },
          },
        ],
      },
    ]);
    expect(state.fogOverrides?.enabled).toBe(true);
  });
});

describe('if 分支', () => {
  it('条件 if：按 test 选择分支', () => {
    const trueState = start([
      {
        id: 'cond-if',
        when: {
          op: 'if',
          test: false,
          refs: { test: { ref_bool: 'c1' } },
          then: turnIsOne,
          else: { op: 'turn_start', turn: 99 },
        },
        effects: [fogEnabled(true)],
      },
    ]);
    expect(trueState.fogOverrides?.enabled).toBe(true);

    const falseState = start([
      {
        id: 'cond-if',
        when: {
          op: 'if',
          test: false,
          refs: { test: { ref_bool: 'c2' } },
          then: { op: 'state_assert', cid: 'c2', path: 'gamestate.turn', cmp: '=', value: 2 },
          else: turnIsOne,
        },
        effects: [fogEnabled(true)],
      },
    ]);
    expect(falseState.fogOverrides?.enabled).toBe(true);
  });

  it('效果 if：字面量 test 选择 then/else', () => {
    const thenState = start([
      {
        id: 'eff-if-then',
        when: { op: 'turn_start', turn: 1 },
        effects: [
          {
            op: 'if',
            test: true,
            then: [fogEnabled(true)],
            else: [fogEnabled(false)],
          },
        ],
      },
    ]);
    expect(thenState.fogOverrides?.enabled).toBe(true);

    const elseState = start([
      {
        id: 'eff-if-else',
        when: { op: 'turn_start', turn: 1 },
        effects: [
          {
            op: 'if',
            test: false,
            then: [fogEnabled(false)],
            else: [fogEnabled(true)],
          },
        ],
      },
    ]);
    expect(elseState.fogOverrides?.enabled).toBe(true);
  });

  it('效果 if：test 可以接 A 与 B', () => {
    const byRef = start([
      {
        id: 'eff-if-ref',
        when: { op: 'and', items: [{ op: 'turn_start', turn: 1 }, turnIsOne] },
        effects: [
          {
            op: 'if',
            test: false,
            refs: { test: { ref_bool: 'c1' } },
            then: [fogEnabled(true)],
            else: [fogEnabled(false)],
          },
        ],
      },
    ]);
    expect(byRef.fogOverrides?.enabled).toBe(true);

    const byCond = start([
      {
        id: 'eff-if-cond',
        when: { op: 'turn_start', turn: 1 },
        effects: [
          {
            op: 'if',
            test: false,
            refs: {
              test: {
                condition: { op: 'state_assert', path: 'gamestate.turn', cmp: '=', value: 1 },
              },
            },
            then: [fogEnabled(true)],
            else: [fogEnabled(false)],
          },
        ],
      },
    ]);
    expect(byCond.fogOverrides?.enabled).toBe(true);
  });

  it('效果 if：嵌套分支与 bool 参数', () => {
    const state = start(
      [
        {
          id: 'nested-if',
          when: { op: 'and', items: [{ op: 'turn_start', turn: 1 }, turnIsOne] },
          effects: [
            {
              op: 'if',
              test: true,
              then: [
                {
                  op: 'if',
                  test: true,
                  then: [
                    {
                      op: 'spawn_soldier',
                      tile: 0,
                      force: 1,
                      strength: 1,
                      movement: false,
                      refs: { movement: { ref_bool: 'c1' } },
                    },
                  ],
                  else: [],
                },
              ],
              else: [],
            },
          ],
        },
      ],
      { 0: [PLAIN, 1, 1] },
    );
    expect(state.tiles[0].soldier?.owner).toBe(1);
    expect(state.tiles[0].soldier?.hasMovement).toBe(true);
  });
});

describe('bool / if 校验', () => {
  const mapWith = (triggers: TriggerDef[]): MapFullData => ({
    ...makeMap({ rows: 3, columns: 3, players: THREE_PLAYERS, tiles: { 0: [PLAIN, 1, 1] } }),
    trigger_schema_version: 2,
    triggers,
  });

  it('A 只能接 bool 槽，且 cid 必须存在', () => {
    expect(
      validateMapData(
        mapWith([
          {
            id: 'bad-a',
            when: { op: 'and', items: [{ op: 'turn_start', turn: 1 }, turnIsOne] },
            effects: [
              {
                op: 'spawn_soldier',
                tile: 0,
                force: 1,
                strength: 1,
                movement: true,
                refs: { strength: { ref_bool: 'c1' } },
              },
            ],
          },
        ]),
      ),
    ).toBe(false);
    expect(
      validateMapData(
        mapWith([
          {
            id: 'missing-a',
            when: { op: 'turn_start', turn: 1 },
            effects: [
              {
                op: 'set_fog',
                enabled: true,
                reveal: [],
                hide: [],
                refs: { enabled: { ref_bool: 'nope' } },
              },
            ],
          },
        ]),
      ),
    ).toBe(false);
  });

  it('B 只能接 bool 槽，且必须是条件对象', () => {
    expect(
      validateMapData(
        mapWith([
          {
            id: 'bad-b',
            when: { op: 'turn_start', turn: 1 },
            effects: [
              {
                op: 'spawn_soldier',
                tile: 0,
                force: 1,
                strength: 1,
                movement: true,
                refs: { strength: { condition: { op: 'state_assert', path: 'gamestate.turn', cmp: '=', value: 1 } } },
              },
            ],
          },
        ]),
      ),
    ).toBe(false);
  });

  it('if 分支至少一侧非空', () => {
    expect(
      validateMapData(
        mapWith([
          {
            id: 'empty-if',
            when: { op: 'turn_start', turn: 1 },
            effects: [{ op: 'if', test: true, then: [], else: [] }],
          },
        ]),
      ),
    ).toBe(false);
  });
});
