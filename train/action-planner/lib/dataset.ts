import type { ActionPhaseExample } from './replay.js';
import { extractActionValueFeatures } from './value.js';
import { AllocationPotentialEvaluator } from './value.js';
import type { ActionIntent, ContinuationEvaluation } from './types.js';

export interface ActionPlannerDatasetRecord {
  schema: 'action-planner-v1';
  source: 'human-replay';
  gameId: string;
  mapId: string;
  phaseIndex: number;
  seat: number;
  turn: number;
  startState: ActionPhaseExample['startState'];
  endState: ActionPhaseExample['endState'];
  rawIntents: ActionIntent[];
  terminalReason: ActionPhaseExample['terminalReason'];
  replayComplete: boolean;
  startKey: string;
  endKey: string;
  actionFeatures: ReturnType<typeof extractActionValueFeatures>;
  continuation: ContinuationEvaluation;
  evaluator: { source: string; version: string };
}

export function toDatasetRecord(
  example: ActionPhaseExample,
  evaluator = new AllocationPotentialEvaluator(),
): ActionPlannerDatasetRecord {
  const actionFeatures = extractActionValueFeatures(example.endState, example.seat);
  const continuation = evaluator.evaluate(example.endState, example.seat);
  return {
    schema: 'action-planner-v1',
    source: 'human-replay',
    gameId: example.gameId,
    mapId: example.mapId,
    phaseIndex: example.phaseIndex,
    seat: example.seat,
    turn: example.turn,
    startState: example.startState,
    endState: example.endState,
    rawIntents: [...example.rawIntents],
    terminalReason: example.terminalReason,
    replayComplete: example.complete,
    startKey: example.startKey,
    endKey: example.endKey,
    actionFeatures,
    continuation,
    evaluator: { source: continuation.source, version: continuation.version },
  };
}

export function serializeDatasetRecord(record: ActionPlannerDatasetRecord): string {
  return JSON.stringify(record);
}
