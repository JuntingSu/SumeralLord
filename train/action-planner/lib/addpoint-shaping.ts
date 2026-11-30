// ADD_POINT 方案的即时 shaping 价值：复用 il-ppo 的加点奖励条目。
// 这是“看得见落点”的势函数（保护据点/回应进攻/创造威胁/威慑等），
// 用于搜索教师在候选方案之间排序；不是 v1 行为标签。
import type { GameState } from '@dl/shared';
import { ILPPOEnv } from '../../il-ppo/env/env.js';
import { captureBefore, stepReward, terminalReward } from '../../il-ppo/env/reward.js';
import { allocationToIntents } from './addpoint.js';

export function addPointPlanShaping(
  state: GameState,
  seat: number,
  allocation: ReadonlyMap<number, number>,
): number {
  const points = state.forces.find((force) => force.seat === seat)?.points ?? 0;
  const intents = allocationToIntents(allocation, points);
  if (intents.length === 0) return 0;
  const env = ILPPOEnv.fromState(state);
  let total = 0;
  for (const intent of intents) {
    const before = captureBefore(env, seat);
    const chain = env.step(intent, seat);
    if (chain.length === 0) break;
    total += stepReward(env, seat, chain, before).reward;
  }
  if (env.state.finished) total += terminalReward(env, seat);
  return total;
}
