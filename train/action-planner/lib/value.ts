import {
  isStrongholdTerrain,
  isNeutralOwner,
  listAiActions,
  applyIntent,
} from '@dl/shared';
import type { GameState, PlayerIntent } from '@dl/shared';
import type {
  ActionValueFeatures,
  ActionValueWeights,
  AddPointContinuationEvaluator,
  ContinuationEvaluation,
} from './types.js';

export const DEFAULT_ACTION_VALUE_WEIGHTS: ActionValueWeights = {
  ownStrength: 1,
  enemyStrength: -1,
  ownLinked: 1.5,
  enemyLinked: -1.5,
  ownMovable: 0.25,
  enemyMovable: -0.25,
  ownStrongholds: 4,
  enemyStrongholds: -4,
  ownPoints: 0.2,
  ownAddableCount: 0.2,
  ownPressure: -0.5,
  enemyPressure: 0.5,
};

function summarize(state: GameState, seat: number): Omit<ActionValueFeatures, 'scalarValue'> {
  const me = state.forces.find((force) => force.seat === seat);
  const enemySeats = state.forces.filter((force) => force.exists && force.seat !== seat).map((force) => force.seat);
  let ownStrength = 0;
  let enemyStrength = 0;
  let ownLinked = 0;
  let enemyLinked = 0;
  let ownMovable = 0;
  let enemyMovable = 0;
  let ownStrongholds = 0;
  let enemyStrongholds = 0;
  let ownAddableCount = 0;
  for (const tile of state.tiles) {
    const soldier = tile.soldier;
    if (!soldier) continue;
    const own = soldier.owner === seat;
    const enemy = !own && !isNeutralOwner(soldier.owner) && enemySeats.includes(soldier.owner);
    if (!own && !enemy) continue;
    if (own) {
      ownStrength += soldier.strength;
      if (soldier.isLinked) {
        ownLinked++;
        ownAddableCount++;
      }
      if (soldier.hasMovement && !(soldier.isLinked && soldier.strength === 1)) ownMovable++;
      if (isStrongholdTerrain(tile.terrain)) ownStrongholds++;
    } else {
      enemyStrength += soldier.strength;
      if (soldier.isLinked) enemyLinked++;
      if (soldier.hasMovement && !(soldier.isLinked && soldier.strength === 1)) enemyMovable++;
      if (isStrongholdTerrain(tile.terrain)) enemyStrongholds++;
    }
  }
  const ownActions = state.phase === 'ACTION' ? listAiActions(state, seat).length : 0;
  const enemyActions = enemySeats.reduce((sum, enemy) => sum + listAiActions({ ...state, currentSeat: enemy }, enemy).length, 0);
  return {
    ownStrength,
    enemyStrength,
    ownLinked,
    enemyLinked,
    ownMovable,
    enemyMovable,
    ownStrongholds,
    enemyStrongholds,
    ownPoints: me?.points ?? 0,
    ownAddableCount,
    ownPressure: enemyActions,
    enemyPressure: ownActions,
  };
}

export function extractActionValueFeatures(
  state: GameState,
  seat: number,
  weights: Partial<ActionValueWeights> = {},
): ActionValueFeatures {
  const values = summarize(state, seat);
  const w = { ...DEFAULT_ACTION_VALUE_WEIGHTS, ...weights };
  let scalarValue = 0;
  for (const key of Object.keys(w) as Array<keyof ActionValueWeights>) {
    scalarValue += values[key] * w[key];
  }
  return { ...values, scalarValue };
}

function terminalScore(state: GameState, seat: number): number | null {
  if (!state.finished) return null;
  const force = state.forces.find((item) => item.seat === seat);
  if (!force || state.winningTeam === null || state.winningTeam < 0) return 0;
  return force.team === state.winningTeam ? 1_000_000 : -1_000_000;
}

export interface AllocationPotentialOptions {
  version?: string;
  maxPlans?: number;
  exactPointLimit?: number;
  weights?: Partial<ActionValueWeights>;
}

/**
 * Deterministic ADD_POINT continuation. It is a potential evaluator, not a claim
 * about the deployed ADD_POINT policy. Plans are replayed through the reducer.
 */
export class AllocationPotentialEvaluator implements AddPointContinuationEvaluator {
  readonly source = 'allocation-potential' as const;
  readonly version: string;
  private readonly options: Required<AllocationPotentialOptions>;

  constructor(options: AllocationPotentialOptions = {}) {
    this.options = {
      version: options.version ?? 'allocation-potential-v1',
      maxPlans: options.maxPlans ?? 64,
      exactPointLimit: options.exactPointLimit ?? 4,
      weights: options.weights ?? {},
    };
    this.version = this.options.version;
  }

  evaluate(state: GameState, seat: number = state.currentSeat): ContinuationEvaluation {
    const terminal = terminalScore(state, seat);
    if (terminal !== null) {
      return {
        scalarValue: terminal,
        features: { terminal },
        complete: true,
        source: this.source,
        version: this.version,
      };
    }
    if (state.phase !== 'ADD_POINT') {
      const features = extractActionValueFeatures(state, seat, this.options.weights);
      return {
        scalarValue: features.scalarValue,
        features: { ...features, invalidPhase: 1 },
        complete: false,
        source: this.source,
        version: this.version,
      };
    }
    const force = state.forces.find((item) => item.seat === seat);
    const targets = state.tiles
      .map((tile, coordinate) => ({ tile, coordinate }))
      .filter(({ tile }) => tile.soldier?.owner === seat && tile.soldier.isLinked)
      .map(({ coordinate }) => coordinate);
    const points = force?.points ?? 0;
    const plans = this.enumeratePlans(targets, points);
    let best: { state: GameState; intents: PlayerIntent[]; score: number; features: ActionValueFeatures } | null = null;
    let complete = plans.length <= this.options.maxPlans;
    for (const intents of plans.slice(0, this.options.maxPlans)) {
      const replay = this.replay(state, seat, intents);
      if (!replay) continue;
      const features = extractActionValueFeatures(replay, seat, this.options.weights);
      if (!best || features.scalarValue > best.score) {
        best = { state: replay, intents, score: features.scalarValue, features };
      }
    }
    if (!best) {
      const features = extractActionValueFeatures(state, seat, this.options.weights);
      return {
        scalarValue: features.scalarValue,
        features: { ...features, noPlan: 1 },
        complete: false,
        source: this.source,
        version: this.version,
      };
    }
    return {
      scalarValue: best.score,
      features: { ...best.features, planCount: plans.length },
      representativePlan: best.intents,
      endState: best.state,
      complete,
      source: this.source,
      version: this.version,
    };
  }

  private enumeratePlans(targets: number[], points: number): PlayerIntent[][] {
    if (points <= 0 || targets.length === 0) return [[]];
    const plans: PlayerIntent[][] = [[]];
    const max = this.options.exactPointLimit;
    if (points <= max && targets.length <= 8) {
      const visit = (prefix: PlayerIntent[], remaining: number, start: number): void => {
        plans.push([...prefix, { intentType: 'SWITCH_PHASE' }]);
        if (remaining === 0) {
          plans.push([...prefix]);
          return;
        }
        for (let i = start; i < targets.length; i++) {
          visit(
            [...prefix, { intentType: 'ADD_POINT', coordinate: targets[i], amount: 1 }],
            remaining - 1,
            i,
          );
        }
      };
      visit([], points, 0);
      return plans;
    }
    for (const coordinate of targets) {
      plans.push([
        { intentType: 'ADD_POINT', coordinate, amount: points },
      ]);
    }
    plans.push([{ intentType: 'SWITCH_PHASE' }]);
    return plans;
  }

  private replay(state: GameState, seat: number, intents: PlayerIntent[]): GameState | null {
    let current = state;
    for (const intent of intents) {
      const result = applyIntent(current, { actor: { kind: 'PLAYER', seat }, intent });
      if (!result.ok) return null;
      current = result.state;
      if (current.currentSeat !== seat || current.phase !== 'ADD_POINT') break;
    }
    return current;
  }
}
