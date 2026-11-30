import type {
  ActionCandidate,
  PlannerObservation,
  PolicyModel,
} from './types.js';

/** Deterministic policy used when no neural checkpoint is available. */
export class CanonicalPolicy implements PolicyModel {
  choose(observation: PlannerObservation): number {
    return observation.candidates.length > 0 ? 0 : -1;
  }
}

/** Adapter for a model that returns candidate logits for one observation. */
export class LogitPolicy implements PolicyModel {
  constructor(private readonly logits: (observation: PlannerObservation) => number[] | Promise<number[]>) {}

  async choose(observation: PlannerObservation): Promise<number> {
    const values = await this.logits(observation);
    let best = -1;
    let bestValue = -Infinity;
    for (let i = 0; i < observation.candidates.length; i++) {
      const value = values[i] ?? -Infinity;
      if (value > bestValue) {
        bestValue = value;
        best = i;
      }
    }
    return best;
  }
}

export function actionCandidateKeys(candidates: readonly ActionCandidate[]): string[] {
  return candidates.map((candidate) => candidate.key);
}
