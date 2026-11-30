// ADD_POINT 1-ply 对手 rollout 评分：
//   我方方案落地 → 切到对手 → 对手用 action planner 走一个 ACTION 阶段 → 以行动后局面
//   从“我方 seat”视角的价值特征作为分数。
// 这样加点落点会通过“对手能打成什么”体现出来，而不是只看全局摘要。
import { applyIntent } from '@dl/shared';
import type { GameState, PlayerIntent } from '@dl/shared';
import { allocationToIntents, type AddPointIntent } from './addpoint.js';
import { applyAllocationIntents } from './addpoint-pair.js';
import { heuristicAllocation } from './addpoint-heuristic.js';
import { extractActionValueFeatures } from './value.js';

export interface OpponentRolloutOptions {
  /** 对手一个 ACTION 阶段的计划（通常 action-planner + 策略模型）。 */
  planOpponent: (state: GameState, seat: number) => Promise<PlayerIntent[]>;
  /** 可选：继续走我方下一个 ACTION 阶段，再评分（1.5-ply，能看到加点准备是否兑现）。 */
  planOurAction?: (state: GameState, seat: number) => Promise<PlayerIntent[]>;
  /** 对手行动阶段结束后的评分函数；缺省用 action value features（我方视角）。 */
  score?: (state: GameState, seat: number) => number;
}

export interface OpponentRolloutResult {
  value: number;
  endState: GameState;
  opponentSeat: number;
}

/** 把方案落地、切到对手、对手走一个行动阶段，返回我方视角分数。 */
export async function addPointOpponentRolloutValue(
  state: GameState,
  seat: number,
  allocation: ReadonlyMap<number, number>,
  options: OpponentRolloutOptions,
): Promise<OpponentRolloutResult> {
  const points = state.forces.find((force) => force.seat === seat)?.points ?? 0;
  const intents: AddPointIntent[] = allocationToIntents(allocation, points);
  let current = applyAllocationIntents(state, seat, allocation);
  if (!current.finished && current.currentSeat === seat && current.phase === 'ADD_POINT') {
    const switched = applyIntent(current, { actor: { kind: 'PLAYER', seat }, intent: { intentType: 'SWITCH_PHASE' } });
    if (switched.ok) current = switched.state;
  }
  void intents;
  if (current.finished) {
    const terminal = state.winningTeam !== null && state.winningTeam >= 0
      ? (state.forces.find((force) => force.seat === seat)?.team === state.winningTeam ? 1 : -1)
      : 0;
    return { value: terminal * 1000, endState: current, opponentSeat: current.currentSeat };
  }
  const opponentSeat = current.currentSeat;
  if (current.phase !== 'ACTION') {
    return {
      value: extractActionValueFeatures(current, seat).scalarValue,
      endState: current,
      opponentSeat,
    };
  }
  const opponentIntents = await options.planOpponent(current, opponentSeat);
  let after = current;
  for (const intent of opponentIntents) {
    if (after.finished || after.currentSeat !== opponentSeat || after.phase !== 'ACTION') break;
    const result = applyIntent(after, { actor: { kind: 'PLAYER', seat: opponentSeat }, intent });
    if (!result.ok) break;
    after = result.state;
  }
  if (!after.finished && after.currentSeat === opponentSeat && after.phase === 'ACTION') {
    const switched = applyIntent(after, { actor: { kind: 'PLAYER', seat: opponentSeat }, intent: { intentType: 'SWITCH_PHASE' } });
    if (switched.ok) after = switched.state;
  }
  // 对手的加点阶段：用启发式补完，避免对手带着未花点数进入我方回合。
  if (!after.finished && after.currentSeat === opponentSeat && after.phase === 'ADD_POINT') {
    after = applyAllocationIntents(after, opponentSeat, heuristicAllocation(after, opponentSeat));
    if (!after.finished && after.currentSeat === opponentSeat && after.phase === 'ADD_POINT') {
      const switched = applyIntent(after, { actor: { kind: 'PLAYER', seat: opponentSeat }, intent: { intentType: 'SWITCH_PHASE' } });
      if (switched.ok) after = switched.state;
    }
  }
  // 1.5-ply：继续我方一个 ACTION 阶段，看加点准备能否兑现。
  if (!after.finished && after.currentSeat === seat && after.phase === 'ACTION' && options.planOurAction) {
    const ourIntents = await options.planOurAction(after, seat);
    for (const intent of ourIntents) {
      if (after.finished || after.currentSeat !== seat || after.phase !== 'ACTION') break;
      const result = applyIntent(after, { actor: { kind: 'PLAYER', seat }, intent });
      if (!result.ok) break;
      after = result.state;
    }
    if (!after.finished && after.currentSeat === seat && after.phase === 'ACTION') {
      const switched = applyIntent(after, { actor: { kind: 'PLAYER', seat }, intent: { intentType: 'SWITCH_PHASE' } });
      if (switched.ok) after = switched.state;
    }
  }
  const score = options.score ?? ((valueState: GameState, valueSeat: number) =>
    extractActionValueFeatures(valueState, valueSeat).scalarValue);
  return { value: score(after, seat), endState: after, opponentSeat };
}
