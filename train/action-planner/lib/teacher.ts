import { hexDistance, isStrongholdTerrain, listAiActions } from '@dl/shared';
import type { GameState, PlayerIntent } from '@dl/shared';
import { enumerateActionCandidates } from './candidates.js';
import { applyPlannerIntent } from './reducer.js';
import type { ActionPhaseExample } from './replay.js';
import type { ActionCandidate, ActionIntent } from './types.js';

export interface TeacherSourceMeta {
  source: 'v1-selfplay' | 'human' | 'unknown';
  searchMode: 'argmax' | 'sample' | 'unknown';
  temperature: number | null;
  seatWeightVersion: number | null;
  truncated: boolean;
  censored: boolean;
  gameReason: string | null;
}

export interface ActionTeacherRecord {
  schema: 'action-planner-teacher-v1';
  gameId: string;
  mapId: string;
  phaseIndex: number;
  seat: number;
  turn: number;
  stepIndex: number;
  source: TeacherSourceMeta;
  stateFeatures: number[];
  candidates: number[][];
  labelIndex: number;
  label: [number, number, number];
  /** 该座位视角的对局结果：胜 +1 / 负 -1 / 平 0；日志未结束时为 null（不参与 value 损失）。 */
  value: number | null;
}

const INTENT_KIND: Record<ActionCandidate['kind'], number> = {
  MOVE: 0,
  ATTACK: 1,
  SWITCH_PHASE: 2,
};

const clamp = (value: number, lo = -10, hi = 10): number => Math.max(lo, Math.min(hi, value));
const normTile = (tile: number, n: number): number => (tile < 0 ? -1 : n <= 1 ? 0 : tile / (n - 1));
const normStrength = (strength: number): number => Math.min(1, strength / 100);

function forceSummary(state: GameState, seat: number): number[] {
  let soldiers = 0;
  let strength = 0;
  let linked = 0;
  let movable = 0;
  let strongholds = 0;
  for (let i = 0; i < state.tiles.length; i++) {
    const tile = state.tiles[i];
    const s = tile.soldier;
    if (!s || s.owner !== seat) continue;
    soldiers++;
    strength += s.strength;
    if (s.isLinked) linked++;
    if (s.hasMovement && !(s.isLinked && s.strength === 1)) movable++;
    if (isStrongholdTerrain(tile.terrain)) strongholds++;
  }
  const force = state.forces.find((item) => item.seat === seat);
  return [soldiers, strength, linked, movable, strongholds, force?.points ?? 0];
}

export function stateFeatures(state: GameState, seat: number): number[] {
  const enemies = state.forces.filter((force) => force.exists && force.seat !== seat).map((force) => force.seat);
  const own = forceSummary(state, seat);
  const enemy = enemies.length > 0 ? forceSummary(state, enemies[0]) : [0, 0, 0, 0, 0, 0];
  const ownActions = listAiActions(state, seat).length;
  const enemyActions = enemies.length > 0
    ? enemies.reduce((sum, enemySeat) => sum + listAiActions({ ...state, currentSeat: enemySeat }, enemySeat).length, 0)
    : 0;
  const empty = state.tiles.filter((tile) => tile.soldier === null).length;
  return [
    state.rows / 32,
    state.columns / 32,
    state.cylindrical ? 1 : 0,
    Math.min(1, state.turn / 60),
    state.currentSeat === seat ? 1 : 0,
    ...own.map((value, index) => index === 1 || index === 5 ? Math.min(1, value / 200) : Math.min(1, value / 100)),
    ...enemy.map((value, index) => index === 1 || index === 5 ? Math.min(1, value / 200) : Math.min(1, value / 100)),
    Math.min(1, ownActions / 128),
    Math.min(1, enemyActions / 128),
    Math.min(1, empty / Math.max(1, state.tiles.length)),
    state.finished ? 1 : 0,
  ];
}

export function candidateFeatures(state: GameState, candidate: ActionCandidate): number[] {
  const n = state.tiles.length;
  const intent = candidate.intent;
  if (intent.intentType === 'SWITCH_PHASE') {
    return [0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }
  const fromTile = state.tiles[intent.from];
  const toTile = state.tiles[intent.to];
  const from = fromTile.soldier;
  const to = toTile.soldier;
  const me = state.currentSeat;
  const sameTeam = to?.owner === me || state.forces.some(
    (force) => force.seat === to?.owner && force.seat !== me && force.team === state.forces.find((x) => x.seat === me)?.team,
  );
  return [
    INTENT_KIND[candidate.kind],
    normTile(intent.from, n),
    normTile(intent.to, n),
    fromTile.terrain / 5,
    toTile.terrain / 5,
    normStrength(from?.strength ?? 0),
    from?.isLinked ? 1 : 0,
    from?.hasMovement ? 1 : 0,
    to ? 1 : 0,
    normStrength(to?.strength ?? 0),
    to?.isLinked ? 1 : 0,
    to?.counter ? Math.min(1, to.counter / 1_000_000_000) : 0,
    isStrongholdTerrain(toTile.terrain) ? 1 : 0,
    sameTeam ? 1 : 0,
    hexDistance(intent.from, intent.to, {
      rows: state.rows,
      columns: state.columns,
      cylindrical: state.cylindrical,
    }) / 16,
    0,
    0,
  ];
}

function intentEqual(a: PlayerIntent, b: ActionIntent): boolean {
  if (a.intentType !== b.intentType) return false;
  if (a.intentType === 'SWITCH_PHASE' && b.intentType === 'SWITCH_PHASE') return true;
  if ((a.intentType === 'MOVE' || a.intentType === 'ATTACK') && (b.intentType === 'MOVE' || b.intentType === 'ATTACK')) {
    return a.from === b.from && a.to === b.to;
  }
  return false;
}

/** 终局结果标签（该座位视角）：胜 +1 / 负 -1 / 平 0；未结束返回 null。 */
export function outcomeForSeat(state: GameState, seat: number): number | null {
  if (!state.finished) return null;
  const force = state.forces.find((item) => item.seat === seat);
  if (!force) return null;
  if (state.winningTeam === null || state.winningTeam < 0) return 0;
  return force.team === state.winningTeam ? 1 : -1;
}

/** Convert a validated ACTION phase trace into dynamic-candidate teacher-forcing rows. */
export function phaseToTeacherRecords(
  example: ActionPhaseExample,
  source: TeacherSourceMeta,
  value: number | null = null,
): { records: ActionTeacherRecord[]; unmatched: number } {
  let state = example.startState;
  const records: ActionTeacherRecord[] = [];
  let unmatched = 0;
  for (let stepIndex = 0; stepIndex < example.rawIntents.length; stepIndex++) {
    const intent = example.rawIntents[stepIndex];
    const candidates = enumerateActionCandidates(state);
    const labelIndex = candidates.findIndex((candidate) => intentEqual(intent, candidate.intent));
    if (labelIndex < 0) {
      unmatched++;
      break;
    }
    records.push({
      schema: 'action-planner-teacher-v1',
      gameId: example.gameId,
      mapId: example.mapId,
      phaseIndex: example.phaseIndex,
      seat: example.seat,
      turn: example.turn,
      stepIndex,
      source,
      stateFeatures: stateFeatures(state, example.seat).map((value) => clamp(value)),
      candidates: candidates.map((candidate) => candidateFeatures(state, candidate).map((value) => clamp(value))),
      labelIndex,
      label: [INTENT_KIND[intent.intentType as ActionCandidate['kind']],
        intent.intentType === 'SWITCH_PHASE' ? -1 : intent.from,
        intent.intentType === 'SWITCH_PHASE' ? -1 : intent.to],
      value,
    });
    const applied = applyPlannerIntent(state, example.seat, intent);
    if (!applied.result.ok) {
      unmatched++;
      break;
    }
    state = applied.result.state;
    if (applied.terminal && stepIndex !== example.rawIntents.length - 1) {
      unmatched++;
      break;
    }
  }
  return { records, unmatched };
}
