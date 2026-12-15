// online.ts — 难度 3（UCT）接入 API（train/uct-v1 最小可运行版）
// 供 backend ai-bot 子进程调用：启动时注入训练权重（缺省种子权重），回合内以 argmax 生成完整意图序列。
// 决策=链级 UCT（动作=行为链，加点进树，位置候选=全部连兵+据点，叶=我方第 2 个下一回合 ADD_POINT 起点），
// 动态 sims：先跑 1200，根动作"已明确"即停，否则加块到 6400 或 30s；热分支叶展开 1 回合。
import { mctsDecide } from './mcts.js';
import { SEED_TE_WEIGHTS } from './eval.js';
import type { TeWeights } from './eval.js';
import type { GameState, PlayerIntent } from '@dl/shared';

let currentWeights: TeWeights = { mid: [...SEED_TE_WEIGHTS.mid], late: [...SEED_TE_WEIGHTS.late] };

/** 注入训练权重（bot 启动时从权重文件加载；缺省 = 种子权重） */
export function initUctWeights(weights: TeWeights): void {
  currentWeights = { mid: [...weights.mid], late: [...weights.late] };
}

/** 当前生效权重（诊断） */
export function getUctWeights(): TeWeights {
  return { mid: [...currentWeights.mid], late: [...currentWeights.late] };
}

export interface OnlineUctOptions {
  /** 动态 sims 的上限（默认 6400） */
  simulations?: number;
  /** 每原点保留的链数（默认 25） */
  topChains?: number;
  /** 动态 sims 的时间上限（毫秒；默认 30000） */
  timeBudgetMs?: number;
}

/**
 * 难度 3 回合计划：返回完整意图序列（行动阶段 MOVE/ATTACK + SWITCH_PHASE + 加点阶段 ADD_POINT/SWITCH_PHASE），
 * 调用方按序逐条提交（与难度 2 同一套提交机制）。
 */
export function planUctTurn(state: GameState, seat: number, opts?: OnlineUctOptions): PlayerIntent[] {
  const decision = mctsDecide(state, seat, currentWeights, {
    simulations: 30,
    mode: 'argmax',
    actionSearch: 'uct',
    actionGranularity: 'chain',
    actionSimulations: opts?.simulations ?? 6400,
    actionTopChains: opts?.topChains ?? 25,
    actionLeafTurns: 2,
    actionAdaptiveSims: true,
    actionSimChunk: 1200,
    actionTimeBudgetMs: opts?.timeBudgetMs ?? 30000,
    actionGapZ: 2,
    actionDeepenVisits: 250,
    actionDeepenExtraTurns: 1,
    actionAddpointInTree: true,
    actionAddpointPosMode: 'all',
    actionAddpointPrior: true,
    actionAddpointOpenFactor: 8,
  });
  return [...decision.plan.actionIntents, ...decision.plan.addPointIntents];
}
