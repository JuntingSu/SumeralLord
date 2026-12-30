// P3 黄金对照：把 P0 的 8 个旧场景移植成 v4 定义，沿用同一地图/意图。
// 只比较事件链、diff 与运行时快照；stateHash 含触发器定义，v2/v4 不可比。
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  applyIntent,
  diffGameState,
  hashGameState,
  initState,
  REDUCER_VERSION,
  stableStringify,
} from '../../src/index.js';
import type {
  ComponentNode,
  GameEvent,
  GameState,
  InitStateInput,
  MapFullData,
  ParamValue,
  PlayerIntent,
  TriggerDefV4,
} from '../../src/index.js';
import { DEFAULT_TIME, PLAIN, assignments, makeMap } from '../helpers.js';

const THREE_PLAYERS = [
  { seat: 1, team: 1 },
  { seat: 2, team: 2 },
  { seat: 3, team: 3 },
];

export interface GoldenIntent {
  actor: 'PLAYER' | 'AI';
  seat: number;
  intent: PlayerIntent;
  prepare?: (state: GameState) => GameState;
}

export interface GoldenScenario {
  id: string;
  map: MapFullData;
  init: Omit<InitStateInput, 'map'>;
  intents: GoldenIntent[];
}

export interface GoldenStep {
  intent: PlayerIntent;
  ok: boolean;
  reason?: string;
  chain?: GameEvent[];
  diff?: ReturnType<typeof diffGameState>;
  runtime: GameState['triggerRuntime'];
  stateHash: string;
}

function literal(value: unknown, type?: string): ParamValue {
  return type
    ? { kind: 'literal', type, value: value as never }
    : { kind: 'literal', value: value as never };
}

function node(op: string, params: Record<string, ParamValue> = {}, slots?: Record<string, ComponentNode | ComponentNode[]>): ComponentNode {
  return slots ? { op, params, slots } : { op, params };
}

const currentPlayer = () => node('current_player');
const nextAfterPlayer = () => node('next_after_player');
const playerValue = (): ParamValue => ({ kind: 'value', node: currentPlayer() });
const nextForceValue = (): ParamValue => ({ kind: 'value', node: nextAfterPlayer() });
const anyOwner = (): ParamValue => ({ kind: 'value', node: node('any_value') });

function showText(textId: string, text: string, placement: ParamValue): ComponentNode {
  return node('show_text', {
    text_id: literal(textId),
    text: literal(text),
    placement,
  });
}

function position(n: number): ParamValue {
  return literal(n, 'position');
}

function atTile(tile: number): ParamValue {
  return literal(tile, 'tile');
}

function turnStart(turn: number, effects: ComponentNode[], extra: Partial<TriggerDefV4> = {}): TriggerDefV4 {
  return {
    id: extra.id ?? `turn-${turn}`,
    when: node('turn_start', { turn: literal(turn, 'int') }),
    effects,
    ...extra,
  };
}

function phaseGate(
  op: 'phase_start' | 'phase_end',
  force: ParamValue,
  phase: string,
  turn: number,
  effects: ComponentNode[],
  extra: Partial<TriggerDefV4> = {},
): TriggerDefV4 {
  return {
    id: extra.id ?? `${op}-${phase}`,
    when: node(op, {
      force,
      phase: literal(phase, 'phase'),
      turn: literal(turn, 'int'),
    }),
    effects,
    ...extra,
  };
}

function tileClaim(time = 3): Partial<TriggerDefV4> {
  return { id: `claim-${time}` };
}

function stateAssert(path: string, cmp: string, value?: ParamValue): ComponentNode {
  const params: Record<string, ParamValue> = {
    path: literal(path),
    cmp: literal(cmp),
  };
  if (value) params.value = value;
  return node('state_assert', params);
}

function loadMap(relativePath: string): MapFullData {
  const path = fileURLToPath(new URL(relativePath, import.meta.url));
  return JSON.parse(readFileSync(path, 'utf8')) as MapFullData;
}

function actionMap(): MapFullData {
  return makeMap({
    rows: 3,
    columns: 3,
    players: THREE_PLAYERS,
    tiles: { 0: [PLAIN, 1, 1] },
  }) as MapFullData;
}

function syntheticInit(seed: string): GoldenScenario['init'] {
  return {
    seatAssignments: assignments(
      { seat: 1, playerId: 1 },
      { seat: 2, playerId: 2 },
      { seat: 3, playerId: 3 },
    ),
    timeSettings: DEFAULT_TIME,
    seed,
    triggerMode: true,
    controlledSeat: 1,
    humanPlayerId: 1,
  };
}

const SWITCH_PHASE: PlayerIntent = { intentType: 'SWITCH_PHASE' };
const move = (from: number, to: number): PlayerIntent => ({ intentType: 'MOVE', from, to });

function campaignMap(): MapFullData {
  const map = loadMap('../../../../backend/static/pve_maps/campaign_demo.json');
  const triggers: TriggerDefV4[] = [
    {
      id: 'opening',
      when: node('turn_start', { turn: literal(1, 'int') }),
      effects: [
        showText(
          'intro',
          '战役演示：占领中央据点（第 14 格），击溃蓝方。',
          position(2),
        ),
      ],
    },
    {
      id: 'central-claim',
      once: true,
      when: node('tile_owner_changed', {
        tile: literal(14, 'tile'),
        from: anyOwner(),
        to: literal(1, 'owner'),
      }),
      effects: [
        showText('central', '你占领了中央据点！蓝方伏兵出现。', position(2)),
        node('spawn_soldier', {
          tile: literal(15),
          force: literal(2),
          strength: literal(3),
          movement: literal(false),
        }),
      ],
    },
    {
      id: 'blue-gone',
      when: node('force_gone', { force: literal(2, 'seat') }),
      effects: [showText('victory', '蓝方已被击溃。', position(2))],
    },
  ];
  return { ...map, trigger_schema_version: 4, triggers };
}

function dawnMap(): MapFullData {
  const map = loadMap('../../../../dawn-trigger.json');
  const triggers: TriggerDefV4[] = [
    {
      id: 'show-a',
      once: true,
      when: node('phase_start', {
        force: playerValue(),
        phase: literal('ACTION', 'phase'),
        turn: literal(1, 'int'),
      }),
      effects: [showText('dawn-a', '欢迎来到昏晓', position(1))],
    },
    {
      id: 'hide-a',
      once: true,
      when: stateAssert('gamestate.triggerRuntime.firedCounts.show-a', '>', literal(0)),
      delay: { amount: 1, unit: 'intent' },
      effects: [node('hide_text', { text_id: literal('dawn-a') })],
    },
    {
      id: 'show-b',
      once: true,
      when: node('and', {}, {
        items: [
          stateAssert('gamestate.triggerRuntime.firedCounts.hide-a', '>', literal(0)),
          node('not', {}, {
            item: stateAssert('gamestate.tiles.3.soldier.owner', '=', playerValue()),
          }),
          node('not', {}, {
            item: stateAssert('gamestate.triggerRuntime.firedCounts.hide-b', '>', literal(0)),
          }),
        ],
      }),
      effects: [showText('dawn-b', '请占领坐标3', atTile(3))],
    },
    {
      id: 'hide-b',
      once: true,
      priority: 20,
      when: node('tile_owner_changed', {
        tile: literal(3, 'tile'),
        from: anyOwner(),
        to: playerValue(),
      }),
      effects: [node('hide_text', { text_id: literal('dawn-b') })],
    },
    {
      id: 'spawn-next-force',
      once: true,
      priority: 10,
      when: node('tile_owner_changed', {
        tile: literal(3, 'tile'),
        from: anyOwner(),
        to: playerValue(),
      }),
      effects: [
        node('spawn_soldier', {
          tile: literal(4),
          force: nextForceValue(),
          strength: literal(99),
          movement: literal(false),
        }),
      ],
    },
  ];
  return { ...map, trigger_schema_version: 4, triggers };
}

function scenarios(): GoldenScenario[] {
  return [
    {
      id: 'campaign-demo',
      map: campaignMap(),
      init: {
        seatAssignments: assignments(
          { seat: 1, playerId: 1 },
          { seat: 2, playerId: null, isAI: true },
        ),
        timeSettings: DEFAULT_TIME,
        seed: 'campaign-golden',
        triggerMode: true,
        controlledSeat: 1,
        humanPlayerId: 1,
      },
      intents: [
        { actor: 'PLAYER', seat: 1, intent: SWITCH_PHASE },
        { actor: 'PLAYER', seat: 1, intent: SWITCH_PHASE },
      ],
    },
    {
      id: 'dawn-trigger',
      map: dawnMap(),
      init: {
        seatAssignments: assignments(
          { seat: 1, playerId: 1 },
          { seat: 2, playerId: null, isAI: true },
        ),
        timeSettings: DEFAULT_TIME,
        seed: 'dawn-golden',
        triggerMode: true,
        controlledSeat: 1,
        humanPlayerId: 1,
      },
      intents: [{ actor: 'PLAYER', seat: 1, intent: SWITCH_PHASE }],
    },
    {
      id: 'action-chain',
      map: {
        ...actionMap(),
        trigger_schema_version: 4,
        triggers: [
          {
            id: 'occupy',
            when: node('tile_owner_changed', {
              tile: literal(1, 'tile'),
              from: anyOwner(),
              to: literal(1, 'owner'),
            }),
            effects: [showText('occupy', 'occupy', position(2))],
          },
          {
            id: 'clear-seat-2',
            when: node('tile_owner_changed', {
              tile: literal(1, 'tile'),
              from: anyOwner(),
              to: literal(1, 'owner'),
            }),
            effects: [node('clear_force', { force: literal(2, 'seat') })],
          },
          {
            id: 'seat-2-gone',
            when: node('force_gone', { force: literal(2, 'seat') }),
            effects: [showText('seat-2-gone', 'seat-2-gone', position(2))],
          },
        ],
      },
      init: syntheticInit('golden-action'),
      intents: [
        { actor: 'PLAYER', seat: 1, intent: move(0, 1) },
        { actor: 'PLAYER', seat: 1, intent: SWITCH_PHASE },
      ],
    },
    {
      id: 'world-phase-turn',
      map: {
        ...actionMap(),
        trigger_schema_version: 4,
        triggers: [
          turnStart(1, [showText('turn-1', 'turn-1', position(2))], { id: 'turn-1' }),
          phaseGate('phase_start', literal(1, 'seat'), 'ACTION', 1, [
            showText('player-action-start', 'player-action-start', position(2)),
          ], { id: 'player-action-start' }),
          phaseGate('phase_end', literal(1, 'seat'), 'ACTION', 1, [
            showText('player-action-end', 'player-action-end', position(2)),
          ], { id: 'player-action-end' }),
        ],
      },
      init: syntheticInit('golden-world'),
      intents: [
        { actor: 'PLAYER', seat: 1, intent: SWITCH_PHASE },
        { actor: 'PLAYER', seat: 1, intent: SWITCH_PHASE },
        { actor: 'PLAYER', seat: 1, intent: SWITCH_PHASE },
      ],
    },
    {
      id: 'state-assert-and-values',
      map: {
        ...actionMap(),
        trigger_schema_version: 4,
        triggers: [
          {
            id: 'assert-turn',
            when: stateAssert('gamestate.turn', '=', literal(1)),
            effects: [showText('assert-turn', 'assert-turn', position(2))],
          },
          {
            id: 'assert-current-seat',
            when: stateAssert('gamestate.currentSeat', '=', literal(1)),
            effects: [showText('assert-current-seat', 'assert-current-seat', position(2))],
          },
          {
            id: 'strength-changed',
            when: stateAssert('gamestate.tiles.0.soldier.strength', 'changed'),
            effects: [showText('strength-changed', 'strength-changed', position(2))],
          },
        ],
      },
      init: syntheticInit('golden-state'),
      intents: [
        { actor: 'PLAYER', seat: 1, intent: move(0, 1) },
        { actor: 'PLAYER', seat: 1, intent: SWITCH_PHASE },
      ],
    },
    {
      id: 'delay-units',
      map: {
        ...actionMap(),
        trigger_schema_version: 4,
        triggers: [
          {
            id: 'delay-intent',
            when: node('tile_owner_changed', {
              tile: literal(1, 'tile'),
              from: anyOwner(),
              to: literal(1, 'owner'),
            }),
            delay: { amount: 1, unit: 'intent' },
            effects: [showText('delay-intent', 'delay-intent', position(2))],
          },
          turnStart(1, [showText('delay-turn', 'delay-turn', position(2))], {
            id: 'delay-turn',
            delay: { amount: 1, unit: 'turn' },
          }),
          turnStart(1, [showText('delay-round', 'delay-round', position(2))], {
            id: 'delay-round',
            delay: { amount: 1, unit: 'round' },
          }),
        ],
      },
      init: syntheticInit('golden-delay'),
      intents: [
        { actor: 'PLAYER', seat: 1, intent: move(0, 1) },
        { actor: 'PLAYER', seat: 1, intent: SWITCH_PHASE },
        { actor: 'PLAYER', seat: 1, intent: SWITCH_PHASE },
      ],
    },
    {
      id: 'text-choice-control',
      map: {
        ...actionMap(),
        trigger_schema_version: 4,
        triggers: [
          turnStart(1, [
            node('show_choice_text', {
              text_id: literal('choice'),
              text: literal('请选择'),
              placement: position(1),
              options: literal(['A', 'B'], 'List<string>'),
            }),
          ], { id: 'choice' }),
          turnStart(1, [
            node('set_fog', {
              enabled: literal(true),
              reveal: literal([0, 1], 'List<tile>'),
              hide: literal([], 'List<tile>'),
            }),
          ], { id: 'fog' }),
          turnStart(1, [
            node('update_force', {
              force: literal(1, 'seat'),
              patch: {
                kind: 'patch',
                fields: {
                  name: { kind: 'modifier', modifier: 'unchanged' },
                  flag: { kind: 'modifier', modifier: 'unchanged' },
                  team: { kind: 'modifier', modifier: 'unchanged' },
                  points: literal(5),
                  computer: { kind: 'modifier', modifier: 'unchanged' },
                },
              },
            }),
          ], { id: 'force-patch' }),
        ],
      },
      init: syntheticInit('golden-text'),
      intents: [
        { actor: 'PLAYER', seat: 1, intent: { intentType: 'CHOOSE_TEXT', textId: 'choice', index: 0 } },
        { actor: 'PLAYER', seat: 1, intent: SWITCH_PHASE },
      ],
    },
    {
      id: 'order-and-insert-intents',
      map: {
        ...actionMap(),
        trigger_schema_version: 4,
        triggers: [
          turnStart(1, [
            node('set_turn_order', { order: literal([2, 1, 3], 'List<seat>') }),
          ], { id: 'order' }),
          turnStart(1, [
            node('insert_move_intent', {
              force: literal(1, 'seat'),
              from: literal(0),
              to: literal(1),
            }),
          ], { id: 'insert-move' }),
          turnStart(1, [
            node('insert_attack_intent', {
              force: literal(1, 'seat'),
              from: literal(1),
              to: literal(2),
            }),
          ], { id: 'insert-attack' }),
          turnStart(1, [
            node('insert_add_point_intent', {
              force: literal(1, 'seat'),
              coordinate: literal(0),
              amount: literal(1),
            }),
          ], { id: 'insert-add-point' }),
        ],
      },
      init: syntheticInit('golden-insert'),
      intents: [{ actor: 'PLAYER', seat: 1, intent: SWITCH_PHASE }],
    },
  ];
}

export const GOLDEN_SCENARIOS_V4 = scenarios();

export function runGoldenScenariosV4(list: GoldenScenario[] = GOLDEN_SCENARIOS_V4) {
  const results = list.map((scenario) => {
    const initResult = initState({ ...scenario.init, map: scenario.map });
    let state = initResult.state;
    const steps: GoldenStep[] = [];

    for (const step of scenario.intents) {
      if (step.prepare) state = step.prepare(state);
      const before = state;
      const result = applyIntent(state, {
        actor:
          step.actor === 'PLAYER'
            ? { kind: 'PLAYER', seat: step.seat }
            : { kind: 'AI', seat: step.seat },
        intent: step.intent,
      });
      if (result.ok) {
        steps.push({
          intent: step.intent,
          ok: true,
          chain: result.chain,
          diff: diffGameState(before, result.state),
          runtime: result.state.triggerRuntime ?? null,
          stateHash: hashGameState(result.state),
        });
        state = result.state;
      } else {
        steps.push({
          intent: step.intent,
          ok: false,
          reason: result.reason,
          runtime: result.state.triggerRuntime ?? null,
          stateHash: hashGameState(result.state),
        });
        state = result.state;
      }
    }

    return {
      id: scenario.id,
      seed: scenario.init.seed,
      init: {
        chain: initResult.chain,
        runtime: initResult.state.triggerRuntime ?? null,
        stateHash: hashGameState(initResult.state),
      },
      steps,
    };
  });

  return { reducerVersion: REDUCER_VERSION, scenarios: results };
}

export function serializeGoldenV4(value: unknown): string {
  return `${JSON.stringify(JSON.parse(stableStringify(value)), null, 2)}\n`;
}
