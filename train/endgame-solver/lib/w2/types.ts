// types.ts — W2 判定器的公开结果类型
import type { GameState, PlayerIntent } from '@dl/shared';

export interface PointAlloc {
  tile: number;
  amount: number;
}

export interface W2Witness {
  attackerSeat: number;
  /** A 的完整回合（ACTION + ADD_POINT + 可能的结束阶段切换） */
  intents: PlayerIntent[];
  points: PointAlloc[];
  /** A 回合结束、D 回合开始时的摘要（便于人读/JSON） */
  postA: {
    turn: number;
    currentSeat: number;
    phase: string;
    dStrongholds: Array<{ tile: number; strength: number }>;
  };
}

export interface DRefutation {
  kind:
    | 'counter-kill'
    | 'unkillable-empty-city'
    | 'point-allocate'
    | 'plant'
    | 'kill-coverage'
    | 'plant-after-kill'
    | 'recapture';
  detail: string;
  intents?: PlayerIntent[];
}

export type W2Verdict = 'true' | 'false' | 'unknown';

export interface W2Stats {
  aCandidates: number;
  dPlans: number;
  dNodes: number;
  elapsedMs: number;
  /** beam fallback 统计 */
  beamNodes: number;
  beamCandidates: number;
  beamMs: number;
  beamTimedOut: boolean;
}

export interface W2Result {
  verdict: W2Verdict;
  /** true 时区分是 W1 直接杀还是 W2 叫杀 */
  mode?: 'w1' | 'w2';
  attackerSeat: number;
  defenderSeat: number | null;
  witness?: W2Witness;
  refutations?: DRefutation[];
  reason?: string;
  stats: W2Stats;
}

/** 内部使用：A 的候选回合 */
export interface ACandidate {
  intents: PlayerIntent[];
  points: PointAlloc[];
  state: GameState; // A 回合结束、D 回合开始
  label: string;
}

/** 内部使用：D 的反驳计划 */
export interface DPlan {
  intents: PlayerIntent[];
  label: string;
}
