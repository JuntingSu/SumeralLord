// online.ts — 难度 3 接入 API（链级 UCT；源自 feat/ai-mcts-training 的 train/mcts/lib/online.ts）
// 供 backend ai-bot 子进程调用：启动时注入训练权重（缺省种子权重），回合内以 argmax UCT 生成完整意图序列，
// 由调用方按序逐条提交（AI_INTENT_SUBMIT），被拒绝的意图丢弃（与对局流语义一致）。
//
// 本目录（uct-v1）的移植口径，与 feat 分支的两点差异：
// 1. **不搬运训练内核**（feat 的 train/game）：UCT 推演直接调用线上内核 @dl/shared 的 applyIntent，
//    即 AI 的模拟器就是服务器/前端同一份 reducer——不存在"训练内核 vs 线上内核"的规则分歧，
//    也不需要 feat 版 online.ts 里的 `OnlineStateLike` / `fromOnlineState` 结构转换。
// 2. 权重状态与难度 2（train/v1/lib/online.ts）各自独立：backend 启动时须分别 init，
//    缺省都回退到同一份种子权重。
//
// 确定性：argmax 决策 + 局面哈希派生种子（同局面同权重 → 同计划）。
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
  /** 链级 UCT 每个决策的模拟数（默认 1200） */
  simulations?: number;
  /** 每原点保留的链数（默认 25） */
  topChains?: number;
  /** 叶深度：交还手数（默认 4 = 跨两轮对手） */
  leafHandovers?: number;
  /** 加点候选位置来源：`rule`（默认，现行规则给出的位置）/ `heuristic` */
  posMode?: 'heuristic' | 'rule';
  /** 单决策时间预算（毫秒；默认 2500，到点用已建树返回） */
  timeBudgetMs?: number;
}

/**
 * 难度 3 回合计划：链级 UCT + 加点进树（位置由现行加点规则给出）+ argmax。
 * 返回完整意图序列（行动阶段 MOVE/ATTACK + SWITCH_PHASE + 加点阶段 ADD_POINT/SWITCH_PHASE），
 * 调用方按序逐条提交（与难度 2 同一套提交机制）。
 */
export function planUctTurn(state: GameState, seat: number, opts?: OnlineUctOptions): PlayerIntent[] {
  const decision = mctsDecide(state, seat, currentWeights, {
    simulations: 30,
    mode: 'argmax',
    actionSearch: 'uct',
    actionGranularity: 'chain',
    actionSimulations: opts?.simulations ?? 1200,
    actionTopChains: opts?.topChains ?? 25,
    actionLeafHandovers: opts?.leafHandovers ?? 4,
    actionAddpointInTree: true,
    actionAddpointPosMode: opts?.posMode ?? 'rule',
    timeBudgetMs: opts?.timeBudgetMs ?? 2500,
  });
  return [...decision.plan.actionIntents, ...decision.plan.addPointIntents];
}
