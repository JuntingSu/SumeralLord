// 触发器黄金输出：用当前（旧）引擎跑固定场景，记录事务链、状态差分与运行时快照。
// 该文件只服务 P0 基线与 P3 差分测试，不属于产品运行时。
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
  GameEvent,
  GameState,
  InitStateInput,
  MapFullData,
  PlayerIntent,
  TriggerDef,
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
  /** 在发意图前对状态做确定性注入（如补一个兵），返回新状态 */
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

export interface GoldenResult {
  id: string;
  seed: string;
  init: {
    chain: GameEvent[];
    runtime: GameState['triggerRuntime'];
    stateHash: string;
  };
  steps: GoldenStep[];
}

function showText(textId: string, text = textId): TriggerDef['effects'][number] {
  return {
    op: 'show_text',
    text_id: textId,
    text,
    placement: { kind: 'screen', position: 'top-right' },
  };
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

function scenarios(): GoldenScenario[] {
  const campaign = loadMap('../../../../backend/static/pve_maps/campaign_demo.json');
  const dawn = loadMap('../../../../dawn-trigger.json');

  return [
    {
      id: 'campaign-demo',
      map: campaign,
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
      map: dawn,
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
      map: { ...actionMap(), trigger_schema_version: 2, triggers: [
        {
          id: 'occupy',
          when: { op: 'tile_owner_changed', tile: 1, from: 'any', to: 1 },
          effects: [showText('occupy')],
        },
        {
          id: 'clear-seat-2',
          when: { op: 'tile_owner_changed', tile: 1, from: 'any', to: 1 },
          effects: [{ op: 'clear_force', force: 2 }],
        },
        {
          id: 'seat-2-gone',
          when: { op: 'force_gone', force: 2 },
          effects: [showText('seat-2-gone')],
        },
      ] },
      init: syntheticInit('golden-action'),
      intents: [
        { actor: 'PLAYER', seat: 1, intent: move(0, 1) },
        { actor: 'PLAYER', seat: 1, intent: SWITCH_PHASE },
      ],
    },
    {
      id: 'world-phase-turn',
      map: { ...actionMap(), trigger_schema_version: 2, triggers: [
        { id: 'turn-1', when: { op: 'turn_start', turn: 1 }, effects: [showText('turn-1')] },
        {
          id: 'player-action-start',
          when: { op: 'phase_start', force: 1, phase: 'ACTION', turn: 1 },
          effects: [showText('player-action-start')],
        },
        {
          id: 'player-action-end',
          when: { op: 'phase_end', force: 1, phase: 'ACTION', turn: 1 },
          effects: [showText('player-action-end')],
        },
      ] },
      init: syntheticInit('golden-world'),
      intents: [
        { actor: 'PLAYER', seat: 1, intent: SWITCH_PHASE },
        { actor: 'PLAYER', seat: 1, intent: SWITCH_PHASE },
        { actor: 'PLAYER', seat: 1, intent: SWITCH_PHASE },
      ],
    },
    {
      id: 'state-assert-and-values',
      map: { ...actionMap(), trigger_schema_version: 2, triggers: [
        {
          id: 'assert-turn',
          when: { op: 'state_assert', path: 'gamestate.turn', cmp: '=', value: 1 },
          effects: [showText('assert-turn')],
        },
        {
          id: 'assert-current-seat',
          when: { op: 'state_assert', path: 'gamestate.currentSeat', cmp: '=', value: 1 },
          effects: [showText('assert-current-seat')],
        },
        {
          id: 'strength-changed',
          when: { op: 'state_assert', path: 'gamestate.tiles.0.soldier.strength', cmp: 'changed' },
          effects: [showText('strength-changed')],
        },
      ] },
      init: syntheticInit('golden-state'),
      intents: [
        { actor: 'PLAYER', seat: 1, intent: move(0, 1) },
        { actor: 'PLAYER', seat: 1, intent: SWITCH_PHASE },
      ],
    },
    {
      id: 'delay-units',
      map: { ...actionMap(), trigger_schema_version: 2, triggers: [
        {
          id: 'delay-intent',
          when: { op: 'tile_owner_changed', tile: 1, from: 'any', to: 1 },
          delay: { amount: 1, unit: 'intent' },
          effects: [showText('delay-intent')],
        },
        {
          id: 'delay-turn',
          when: { op: 'turn_start', turn: 1 },
          delay: { amount: 1, unit: 'turn' },
          effects: [showText('delay-turn')],
        },
        {
          id: 'delay-round',
          when: { op: 'turn_start', turn: 1 },
          delay: { amount: 1, unit: 'round' },
          effects: [showText('delay-round')],
        },
      ] },
      init: syntheticInit('golden-delay'),
      intents: [
        { actor: 'PLAYER', seat: 1, intent: move(0, 1) },
        { actor: 'PLAYER', seat: 1, intent: SWITCH_PHASE },
        { actor: 'PLAYER', seat: 1, intent: SWITCH_PHASE },
      ],
    },
    {
      id: 'text-choice-control',
      map: { ...actionMap(), trigger_schema_version: 2, triggers: [
        {
          id: 'choice',
          when: { op: 'turn_start', turn: 1 },
          effects: [
            {
              op: 'show_choice_text',
              text_id: 'choice',
              text: '请选择',
              placement: { kind: 'screen', position: 'top' },
              options: ['A', 'B'],
            },
          ],
        },
        {
          id: 'fog',
          when: { op: 'turn_start', turn: 1 },
          effects: [{ op: 'set_fog', enabled: true, reveal: [0, 1], hide: [] }],
        },
        {
          id: 'force-patch',
          when: { op: 'turn_start', turn: 1 },
          effects: [{
            op: 'update_force',
            force: 1,
            patch: { name: 'unchanged', flag: 'unchanged', team: 'unchanged', points: 5, computer: 'unchanged' },
          }],
        },
      ] },
      init: syntheticInit('golden-text'),
      intents: [
        { actor: 'PLAYER', seat: 1, intent: { intentType: 'CHOOSE_TEXT', textId: 'choice', index: 0 } },
        { actor: 'PLAYER', seat: 1, intent: SWITCH_PHASE },
      ],
    },
    {
      id: 'order-and-insert-intents',
      map: { ...actionMap(), trigger_schema_version: 2, triggers: [
        {
          id: 'order',
          when: { op: 'turn_start', turn: 1 },
          effects: [{ op: 'set_turn_order', order: [2, 1, 3] }],
        },
        {
          id: 'insert-move',
          when: { op: 'turn_start', turn: 1 },
          effects: [{ op: 'insert_move_intent', force: 1, from: 0, to: 1 }],
        },
        {
          id: 'insert-attack',
          when: { op: 'turn_start', turn: 1 },
          effects: [{ op: 'insert_attack_intent', force: 1, from: 1, to: 2 }],
        },
        {
          id: 'insert-add-point',
          when: { op: 'turn_start', turn: 1 },
          effects: [{ op: 'insert_add_point_intent', force: 1, coordinate: 0, amount: 1 }],
        },
      ] },
      init: syntheticInit('golden-insert'),
      intents: [{ actor: 'PLAYER', seat: 1, intent: SWITCH_PHASE }],
    },
  ];
}

export const GOLDEN_SCENARIOS: GoldenScenario[] = scenarios();

export function runGoldenScenario(scenario: GoldenScenario): GoldenResult {
  const initResult = initState({ ...scenario.init, map: scenario.map });
  let state = initResult.state;
  const steps: GoldenStep[] = [];

  for (const step of scenario.intents) {
    if (step.prepare) state = step.prepare(state);
    const before = state;
    const result = applyIntent(state, {
      actor: step.actor === 'PLAYER'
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
}

export function runGoldenScenarios(list: GoldenScenario[] = GOLDEN_SCENARIOS) {
  return {
    reducerVersion: REDUCER_VERSION,
    scenarios: list.map(runGoldenScenario),
  };
}

/** 键排序后再 pretty-print，保证快照跨运行稳定。 */
export function serializeGolden(value: unknown): string {
  return JSON.stringify(JSON.parse(stableStringify(value)), null, 2) + '\n';
}
