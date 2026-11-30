// ADD_POINT ONNX 策略：局面 -> 每目标选择概率 + 金额档位 -> 预算投影 -> 可重放意图。
// 与 train/action-planner/python/export_addpoint.py 的 meta JSON 配套使用。
import * as ort from 'onnxruntime-node';
import { applyIntent } from '@dl/shared';
import type { GameState, PlayerIntent } from '@dl/shared';
import {
  addPointStateFeatures,
  addPointTargetFeatures,
  allocationToIntents,
  buildAddPointContext,
  type AddPointIntent,
} from './addpoint.js';
import { HeuristicAddPointEvaluator, heuristicAllocation } from './addpoint-heuristic.js';
import type { AddPointContinuationEvaluator, ContinuationEvaluation } from './types.js';

export interface AddPointModelMeta {
  checkpoint?: string;
  onnx?: string;
  config: {
    state_dim: number;
    target_dim: number;
    amount_bins: number;
    hidden: number;
    layers: number;
    heads: number;
    dropout: number;
    threshold: number;
  };
  amount_bins: number[];
  state_mean: number[];
  state_std: number[];
  target_mean: number[];
  target_std: number[];
  metrics?: Record<string, unknown>;
}

export interface AddPointDecision {
  seat: number;
  points: number;
  targetTiles: number[];
  selectProb: number[];
  rawAmounts: number[];
  amounts: number[];
  allocation: Map<number, number>;
  intents: AddPointIntent[];
  value: number;
}

export interface AddPointPolicyOptions {
  /** 选择阈值；缺省用 meta.config.threshold */
  threshold?: number;
  /** 剩余点数是否补到最高优先级目标（v1 默认花光） */
  fill?: boolean;
  /** 先用启发式补防守缺口，再把剩余点数按模型分配（部署增强，非纯 BC） */
  blendHeuristic?: boolean;
}

function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-x));
}

function normalize(values: number[], mean: number[], std: number[]): Float32Array {
  const out = new Float32Array(values.length);
  for (let i = 0; i < values.length; i++) {
    const z = (values[i] - mean[i]) / std[i];
    out[i] = Math.max(-8, Math.min(8, z));
  }
  return out;
}

/** 与 Python addpoint_eval.project_amounts 同口径：超支从低概率削，剩余补到最高概率。 */
export function projectAmounts(
  amounts: number[],
  prob: number[],
  points: number,
  fill: boolean,
): number[] {
  const out = [...amounts];
  const total = out.reduce((sum, value) => sum + value, 0);
  if (total > points) {
    const order = out
      .map((value, index) => ({ value, index }))
      .filter((item) => item.value > 0)
      .sort((a, b) => prob[a.index] - prob[b.index]);
    let excess = total - points;
    for (const item of order) {
      if (excess <= 0) break;
      const cut = Math.min(out[item.index], excess);
      out[item.index] -= cut;
      excess -= cut;
    }
  } else if (total < points && fill) {
    // 与 Python project_amounts 同口径：优先在已分配目标里补，全部为 0 时才在全目标里选。
    const picked: number[] = [];
    for (let i = 0; i < out.length; i++) if (out[i] > 0) picked.push(i);
    const pool = picked.length > 0 ? picked : out.map((_, index) => index);
    let best = -1;
    for (const i of pool) {
      if (best < 0 || prob[i] > prob[best]) best = i;
    }
    if (best >= 0) out[best] += points - total;
  }
  return out;
}

export class OnnxAddPointPolicy implements AddPointContinuationEvaluator {
  readonly source = 'policy' as const;
  readonly version = 'addpoint-onnx-v1';
  /** 同步 continuation 用启发式（action 搜索每个叶子调用，不能 await ONNX）。 */
  private readonly heuristic = new HeuristicAddPointEvaluator();

  private constructor(
    private readonly session: ort.InferenceSession,
    readonly meta: AddPointModelMeta,
  ) {}

  static async load(onnxPath: string, metaPath?: string): Promise<OnnxAddPointPolicy> {
    const resolvedMeta = metaPath ?? onnxPath.replace(/\.onnx$/i, '.json');
    const meta = JSON.parse(await (await import('node:fs/promises')).readFile(resolvedMeta, 'utf8')) as AddPointModelMeta;
    const session = await ort.InferenceSession.create(onnxPath, {
      executionProviders: ['cpu'],
      intraOpNumThreads: 1,
      interOpNumThreads: 1,
    });
    return new OnnxAddPointPolicy(session, meta);
  }

  async decide(state: GameState, seat: number = state.currentSeat, options: AddPointPolicyOptions = {}): Promise<AddPointDecision> {
    if (state.finished || state.phase !== 'ADD_POINT' || state.currentSeat !== seat) {
      throw new Error(`addpoint policy requires ADD_POINT state for seat ${seat}`);
    }
    const ctx = buildAddPointContext(state, seat);
    if (ctx.targets.length === 0) {
      return {
        seat,
        points: ctx.points,
        targetTiles: [],
        selectProb: [],
        rawAmounts: [],
        amounts: [],
        allocation: new Map(),
        intents: ctx.points > 0 ? [{ intentType: 'SWITCH_PHASE' }] : [],
        value: 0,
      };
    }
    const stateFeatures = normalize(addPointStateFeatures(ctx), this.meta.state_mean, this.meta.state_std);
    const targetFeatures = new Float32Array(ctx.targetInfo.length * this.meta.config.target_dim);
    ctx.targetInfo.forEach((info, index) => {
      const row = normalize(addPointTargetFeatures(ctx, info), this.meta.target_mean, this.meta.target_std);
      targetFeatures.set(row, index * this.meta.config.target_dim);
    });
    const mask = new Uint8Array(ctx.targetInfo.length).fill(1);
    const result = await this.session.run({
      state: new ort.Tensor('float32', stateFeatures, [1, this.meta.config.state_dim]),
      targets: new ort.Tensor('float32', targetFeatures, [1, ctx.targetInfo.length, this.meta.config.target_dim]),
      mask: new ort.Tensor('bool', mask, [1, ctx.targetInfo.length]),
    });
    const selectLogit = result.select_logit.data as Float32Array;
    const amountLogits = result.amount_logits.data as Float32Array;
    const bins = this.meta.amount_bins;
    const threshold = options.threshold ?? this.meta.config.threshold ?? 0.5;
    const prob: number[] = [];
    const rawAmounts: number[] = [];
    for (let i = 0; i < ctx.targetInfo.length; i++) {
      prob.push(sigmoid(selectLogit[i]));
      let bestBin = 0;
      let bestValue = -Infinity;
      const base = i * bins.length;
      for (let b = 0; b < bins.length; b++) {
        if (amountLogits[base + b] > bestValue) {
          bestValue = amountLogits[base + b];
          bestBin = b;
        }
      }
      rawAmounts.push(bins[bestBin]);
    }
    let selected = prob.map((p) => p >= threshold);
    if (!selected.some(Boolean)) {
      let best = 0;
      for (let i = 1; i < prob.length; i++) if (prob[i] > prob[best]) best = i;
      selected[best] = true;
    }
    const candidateAmounts = rawAmounts.map((amount, index) => (selected[index] ? amount : 0));
    let amounts = projectAmounts(candidateAmounts, prob, ctx.points, options.fill ?? true);
    if (options.blendHeuristic) {
      const merged = new Map<number, number>();
      let remaining = ctx.points;
      // 1) 防守缺口优先
      for (const info of [...ctx.targetInfo].sort((a, b) => b.defenseDeficit - a.defenseDeficit)) {
        if (remaining <= 0) break;
        const give = Math.min(Math.max(0, info.defenseDeficit), remaining);
        if (give > 0) {
          merged.set(info.tile, give);
          remaining -= give;
        }
      }
      // 2) 剩余点数按模型金额上限 + 概率分配
      const caps = ctx.targets.map((tile, index) => Math.max(0, amounts[index] - (merged.get(tile) ?? 0)));
      while (remaining > 0 && caps.some((cap) => cap > 0)) {
        let best = -1;
        for (let i = 0; i < caps.length; i++) {
          if (caps[i] > 0 && (best < 0 || prob[i] > prob[best])) best = i;
        }
        if (best < 0) break;
        const give = Math.min(caps[best], remaining);
        merged.set(ctx.targets[best], (merged.get(ctx.targets[best]) ?? 0) + give);
        caps[best] -= give;
        remaining -= give;
      }
      // 3) 模型上限用尽仍有剩余：给最高概率目标
      if (remaining > 0) {
        let best = 0;
        for (let i = 1; i < prob.length; i++) if (prob[i] > prob[best]) best = i;
        merged.set(ctx.targets[best], (merged.get(ctx.targets[best]) ?? 0) + remaining);
      }
      amounts = ctx.targets.map((tile) => merged.get(tile) ?? 0);
    }
    const allocation = new Map<number, number>();
    ctx.targets.forEach((tile, index) => {
      if (amounts[index] > 0) allocation.set(tile, amounts[index]);
    });
    const intents = allocationToIntents(allocation, ctx.points);
    const value = (result.value.data as Float32Array)[0] ?? 0;
    return {
      seat,
      points: ctx.points,
      targetTiles: [...ctx.targets],
      selectProb: prob,
      rawAmounts,
      amounts,
      allocation,
      intents,
      value,
    };
  }

  /**
   * 作为 action 搜索的同步 continuation：走启发式分配。
   * 神经网络方案由 async plan() 在真正轮到加点阶段时给出。
   */
  evaluate(state: GameState, seat: number = state.currentSeat): ContinuationEvaluation {
    return this.heuristic.evaluate(state, seat);
  }

  /** 决策 + 回放，返回完整的加点方案与结束局面（async 版本，给 driver 用）。 */
  async plan(state: GameState, seat: number = state.currentSeat, options: AddPointPolicyOptions = {}): Promise<{
    intents: AddPointIntent[];
    endState: GameState;
    decision: AddPointDecision;
  }> {
    const decision = await this.decide(state, seat, options);
    let current = state;
    for (const intent of decision.intents) {
      const result = applyIntent(current, { actor: { kind: 'PLAYER', seat }, intent });
      if (!result.ok) break;
      current = result.state;
    }
    return { intents: decision.intents, endState: current, decision };
  }
}

/** 手工把“方案”送回 action 搜索的简化版 evaluator：只负责特征势，方案由调用方执行。 */
export function planToPlayerIntents(decision: AddPointDecision): PlayerIntent[] {
  return decision.intents.map((intent) => intent as PlayerIntent);
}
