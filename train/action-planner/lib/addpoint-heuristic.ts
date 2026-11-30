// 同步、确定性的 ADD_POINT heuristic evaluator：给 action 搜索当 continuation 用，也作为 baseline。
// 口径：先补防守缺口，再补进攻阈值，剩余给前线/据点/最强兵。
import { applyIntent } from '@dl/shared';
import type { GameState, PlayerIntent } from '@dl/shared';
import {
  allocationToIntents,
  buildAddPointContext,
  type AddPointIntent,
  type TargetInfo,
} from './addpoint.js';
import { extractActionValueFeatures } from './value.js';
import type { AddPointContinuationEvaluator, ContinuationEvaluation } from './types.js';

function priority(info: TargetInfo): number {
  return (
    info.defenseDeficit * 2 +
    info.attackThreshold +
    (info.frontline ? 3 : 0) +
    (info.isStronghold ? 2 : 0) +
    (info.openness ? 0.5 : 0) +
    info.strength * 0.01
  );
}

export function heuristicAllocation(state: GameState, seat: number): Map<number, number> {
  const ctx = buildAddPointContext(state, seat);
  const amounts = new Map<number, number>();
  let remaining = ctx.points;
  const infos = [...ctx.targetInfo];
  if (remaining <= 0 || infos.length === 0) return amounts;

  // 1) 防守缺口（降序）
  for (const info of [...infos].sort((a, b) => b.defenseDeficit - a.defenseDeficit || b.strength - a.strength)) {
    if (remaining <= 0) break;
    const give = Math.min(Math.max(0, info.defenseDeficit), remaining);
    if (give > 0) {
      amounts.set(info.tile, (amounts.get(info.tile) ?? 0) + give);
      remaining -= give;
    }
  }
  // 2) 进攻阈值（降序）
  for (const info of [...infos].sort((a, b) => b.attackThreshold - a.attackThreshold || b.strength - a.strength)) {
    if (remaining <= 0) break;
    const give = Math.min(Math.max(0, info.attackThreshold), remaining);
    if (give > 0) {
      amounts.set(info.tile, (amounts.get(info.tile) ?? 0) + give);
      remaining -= give;
    }
  }
  // 3) 剩余给优先级最高的目标
  if (remaining > 0) {
    let best = infos[0];
    for (const info of infos) if (priority(info) > priority(best)) best = info;
    amounts.set(best.tile, (amounts.get(best.tile) ?? 0) + remaining);
  }
  return amounts;
}

export class HeuristicAddPointEvaluator implements AddPointContinuationEvaluator {
  readonly source = 'policy' as const;
  readonly version = 'addpoint-heuristic-v1';

  evaluate(state: GameState, seat: number = state.currentSeat): ContinuationEvaluation {
    const features = extractActionValueFeatures(state, seat);
    if (state.finished) {
      return {
        scalarValue: features.scalarValue,
        features: { ...features, terminal: 1 },
        complete: true,
        source: this.source,
        version: this.version,
      };
    }
    if (state.phase !== 'ADD_POINT' || state.currentSeat !== seat) {
      return {
        scalarValue: features.scalarValue,
        features: { ...features, invalidPhase: 1 },
        complete: false,
        source: this.source,
        version: this.version,
      };
    }
    const allocation = heuristicAllocation(state, seat);
    let current = state;
    const intents: PlayerIntent[] = allocation.size > 0
      ? allocationToIntents(allocation, features.ownPoints)
      : [{ intentType: 'SWITCH_PHASE' }];
    let applied = 0;
    for (const intent of intents) {
      const result = applyIntent(current, { actor: { kind: 'PLAYER', seat }, intent });
      if (!result.ok) break;
      current = result.state;
      applied++;
    }
    const endFeatures = extractActionValueFeatures(current, seat);
    const complete = current.phase !== 'ADD_POINT' || current.currentSeat !== seat || current.finished;
    return {
      scalarValue: endFeatures.scalarValue,
      features: {
        ...endFeatures,
        claimed: applied,
        planned: intents.length,
        plannedPoints: features.ownPoints - (current.forces.find((force) => force.seat === seat)?.points ?? 0),
        targets: allocation.size,
        complete: complete ? 1 : 0,
      },
      representativePlan: intents as AddPointIntent[],
      endState: current,
      complete,
      source: this.source,
      version: this.version,
    };
  }
}
