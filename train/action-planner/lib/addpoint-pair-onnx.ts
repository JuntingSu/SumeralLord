// 第二轮 pair 模型 ONNX 运行时：第一轮防守 + 模型选目标/extra + 第三轮暴露连兵 fill。
import * as ort from 'onnxruntime-node';
import { applyIntent } from '@dl/shared';
import type { GameState } from '@dl/shared';
import {
  allocationToIntents,
  addPointStateFeatures,
  buildAddPointContext,
  type AddPointIntent,
} from './addpoint.js';
import {
  applyAllocationIntents,
  computePairCandidates,
  defenseOnlyAllocation,
  type PairCandidate,
} from './addpoint-pair.js';
import { pairFeatures } from './addpoint-pair-features.js';
import { buildMacroPhase, MACRO_TARGET_DIM } from './addpoint-macro.js';
import { exposedFill } from './addpoint-teacher.js';

interface PairMeta {
  config: { state_dim: number; pair_dim: number; hidden: number; dropout: number };
  state_mean: number[];
  state_std: number[];
  pair_mean: number[];
  pair_std: number[];
  metrics?: Record<string, unknown>;
}

export interface PairDecision {
  seat: number;
  points: number;
  remaining: number;
  threshold: number;
  selected: Array<{ soldierTile: number; targetTile: number; amount: number; prob: number; x: number }>;
  /** 每兵 top-3（含 skip），供 beam planner 使用；targetTile=-1 表示 skip。 */
  ranked: Array<{
    soldierTile: number;
    targetTile: number;
    amount: number;
    prob: number;
    logit: number;
    x: number;
    base: number;
    maxExtra: number;
    isSkip: boolean;
  }>;
  pairs: number;
}

function normalize(values: number[], mean: number[], std: number[]): Float32Array {
  const out = new Float32Array(values.length);
  for (let i = 0; i < values.length; i++) {
    const z = (values[i] - mean[i]) / std[i];
    out[i] = Math.max(-8, Math.min(8, z));
  }
  return out;
}

function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-x));
}

export class OnnxAddPointPairPolicy {
  private constructor(private readonly session: ort.InferenceSession, readonly meta: PairMeta) {}

  static async load(onnxPath: string, metaPath?: string): Promise<OnnxAddPointPairPolicy> {
    const resolved = metaPath ?? onnxPath.replace(/\.onnx$/i, '.json');
    const meta = JSON.parse(await (await import('node:fs/promises')).readFile(resolved, 'utf8')) as PairMeta;
    const session = await ort.InferenceSession.create(onnxPath, {
      executionProviders: ['cpu'],
      intraOpNumThreads: 1,
      interOpNumThreads: 1,
    });
    return new OnnxAddPointPairPolicy(session, meta);
  }

  async decide(state: GameState, seat: number = state.currentSeat, threshold = 0.0): Promise<PairDecision> {
    const ctx = buildAddPointContext(state, seat);
    const remaining = state.forces.find((force) => force.seat === seat)?.points ?? 0;
    const pairResult = computePairCandidates(state, seat, {
      remaining,
      maxTargetsPerSoldier: 8,
      targetMode: 'all',
    });
    if (pairResult.pairs.length === 0 || remaining <= 0) {
      return { seat, points: ctx.points, remaining, threshold, selected: [], ranked: [], pairs: 0 };
    }
    const pairDim = this.meta.config.pair_dim;
    const needsRelative = pairDim > 23;
    const needsMacro = pairDim > 27;
    const macro = needsMacro ? buildMacroPhase(state, seat) : null;
    const rawState = addPointStateFeatures(ctx);
    const stateFeatures = normalize(
      macro ? [...rawState, ...macro.state] : rawState,
      this.meta.state_mean,
      this.meta.state_std,
    );
    const flat = new Float32Array(pairResult.pairs.length * pairDim);
    const infoByTile = new Map(ctx.targetInfo.map((info) => [info.tile, info]));
    const groupContext = new Map<number, { minX: number; meanX: number; minB: number; meanB: number }>();
    for (const [soldierTile, list] of pairResult.perSoldier) {
      const xs = list.map((pair) => pair.x);
      const bs = list.map((pair) => pair.base);
      groupContext.set(soldierTile, {
        minX: Math.min(...xs),
        meanX: xs.reduce((sum, value) => sum + value, 0) / xs.length,
        minB: Math.min(...bs),
        meanB: bs.reduce((sum, value) => sum + value, 0) / bs.length,
      });
    }
    pairResult.pairs.forEach((pair, index) => {
      const info = infoByTile.get(pair.soldierTile);
      if (!info) return;
      const baseFeatures = pairFeatures(state, seat, info, pair);
      const context = groupContext.get(pair.soldierTile);
      const relative = context
        ? [
          (pair.x - context.minX) / 32,
          (pair.x - context.meanX) / 32,
          (pair.base - context.minB) / 32,
          (pair.base - context.meanB) / 32,
        ]
        : [0, 0, 0, 0];
      const macroFeatures = needsMacro ? (macro?.target.get(pair.targetTile) ?? Array(MACRO_TARGET_DIM).fill(0)) : [];
      const features = needsRelative
        ? [...baseFeatures, ...relative, ...macroFeatures]
        : baseFeatures;
      flat.set(normalize(features, this.meta.pair_mean, this.meta.pair_std), index * pairDim);
    });
    // 每兵追加一个 skip 候选（23 维最后一维 1），与训练时 listwise 分组一致。
    const skipStart = pairResult.pairs.length;
    const skipSoldiers = [...pairResult.keptSoldiers];
    const skipFlat = new Float32Array(skipSoldiers.length * pairDim);
    const sampleBySoldier = new Map<number, number[]>();
    for (const pair of pairResult.pairs) {
      if (!sampleBySoldier.has(pair.soldierTile)) {
        const info = infoByTile.get(pair.soldierTile);
        if (info) sampleBySoldier.set(pair.soldierTile, pairFeatures(state, seat, info, pair));
      }
    }
    skipSoldiers.forEach((soldierTile, index) => {
      const sample = sampleBySoldier.get(soldierTile) ?? Array(pairDim).fill(0);
      const skipVector = [
        ...Array(14).fill(0),
        ...sample.slice(14, 21),
        0,
        1,
        ...(needsRelative ? [0, 0, 0, 0] : []),
        ...(needsMacro ? Array(MACRO_TARGET_DIM).fill(0) : []),
      ];
      skipFlat.set(normalize(skipVector, this.meta.pair_mean, this.meta.pair_std), index * pairDim);
    });
    const allFlat = new Float32Array(flat.length + skipFlat.length);
    allFlat.set(flat);
    allFlat.set(skipFlat, flat.length);
    const mask = new Uint8Array(pairResult.pairs.length + skipSoldiers.length).fill(1);
    const output = await this.session.run({
      state: new ort.Tensor('float32', stateFeatures, [1, this.meta.config.state_dim]),
      pairs: new ort.Tensor('float32', allFlat, [1, pairResult.pairs.length + skipSoldiers.length, pairDim]),
      mask: new ort.Tensor('bool', mask, [1, pairResult.pairs.length + skipSoldiers.length]),
    });
    const logits = output.select_logit.data as Float32Array;
    const extraLogits = output.extra_logits.data as Float32Array;
    const best = new Map<number, { pair: PairCandidate | null; prob: number; logit: number; extra: number }>();
    const rankedMap = new Map<number, Array<{
      soldierTile: number;
      targetTile: number;
      amount: number;
      prob: number;
      logit: number;
      x: number;
      base: number;
      maxExtra: number;
      isSkip: boolean;
    }>>();
    pairResult.pairs.forEach((pair, index) => {
      const logit = logits[index];
      const prob = sigmoid(logit);
      let extra = 0;
      let bestValue = -Infinity;
      const base = index * 5;
      for (let k = 0; k < 5; k++) {
        if (extraLogits[base + k] > bestValue) {
          bestValue = extraLogits[base + k];
          extra = k;
        }
      }
      const previous = best.get(pair.soldierTile);
      if (!previous || logit > previous.logit) {
        best.set(pair.soldierTile, { pair, prob, logit, extra });
      }
      const ranked = rankedMap.get(pair.soldierTile) ?? [];
      ranked.push({
        soldierTile: pair.soldierTile,
        targetTile: pair.targetTile,
        amount: Math.max(1, pair.base + Math.min(extra, pair.maxExtra)),
        prob,
        logit,
        x: pair.x,
        base: pair.base,
        maxExtra: pair.maxExtra,
        isSkip: false,
      });
      rankedMap.set(pair.soldierTile, ranked);
    });
    skipSoldiers.forEach((soldierTile, index) => {
      const logit = logits[skipStart + index];
      const prob = sigmoid(logit);
      const previous = best.get(soldierTile);
      if (!previous || logit > previous.logit) {
        best.set(soldierTile, { pair: null, prob, logit, extra: 0 });
      }
      const ranked = rankedMap.get(soldierTile) ?? [];
      ranked.push({
        soldierTile,
        targetTile: -1,
        amount: 0,
        prob,
        logit,
        x: 0,
        base: 0,
        maxExtra: 0,
        isSkip: true,
      });
      rankedMap.set(soldierTile, ranked);
    });
    const selected = [...best.values()]
      .filter((item): item is { pair: PairCandidate; prob: number; logit: number; extra: number } => item.pair !== null && item.prob >= threshold)
      .map((item) => ({
        soldierTile: item.pair.soldierTile,
        targetTile: item.pair.targetTile,
        amount: Math.max(1, item.pair.base + Math.min(item.extra, item.pair.maxExtra)),
        prob: item.prob,
        x: item.pair.x,
      }))
      .sort((a, b) => b.prob - a.prob);
    // 预算投影：超支时从最低概率的兵开始丢弃。
    let total = selected.reduce((sum, item) => sum + item.amount, 0);
    while (total > remaining && selected.length > 0) {
      const dropped = selected.pop()!;
      total -= dropped.amount;
    }
    const ranked = [...rankedMap.values()]
      .flatMap((items) => items.sort((a, b) => b.logit - a.logit).slice(0, 3));
    return {
      seat,
      points: ctx.points,
      remaining,
      threshold,
      selected,
      ranked,
      pairs: pairResult.pairs.length,
    };
  }

  async planWithFill(state: GameState, seat: number = state.currentSeat, threshold = 0.0): Promise<{
    intents: AddPointIntent[];
    endState: GameState;
    decision: PairDecision;
  }> {
    const points = state.forces.find((force) => force.seat === seat)?.points ?? 0;
    const defense = defenseOnlyAllocation(state, seat);
    const combined = new Map<number, number>(defense);
    let current = applyAllocationIntents(state, seat, defense);
    let decision: PairDecision = { seat, points, remaining: 0, threshold, selected: [], ranked: [], pairs: 0 };
    if (!current.finished && current.currentSeat === seat && current.phase === 'ADD_POINT') {
      decision = await this.decide(current, seat, threshold);
      const round2 = new Map<number, number>();
      for (const item of decision.selected) {
        round2.set(item.soldierTile, (round2.get(item.soldierTile) ?? 0) + item.amount);
        combined.set(item.soldierTile, (combined.get(item.soldierTile) ?? 0) + item.amount);
      }
      current = applyAllocationIntents(current, seat, round2);
    }
    if (!current.finished && current.currentSeat === seat && current.phase === 'ADD_POINT') {
      const fill = exposedFill(current, seat);
      for (const [tile, amount] of fill) combined.set(tile, (combined.get(tile) ?? 0) + amount);
      current = applyAllocationIntents(current, seat, fill);
    }
    if (!current.finished && current.currentSeat === seat && current.phase === 'ADD_POINT') {
      const switched = applyIntent(current, { actor: { kind: 'PLAYER', seat }, intent: { intentType: 'SWITCH_PHASE' } });
      if (switched.ok) current = switched.state;
    }
    // 返回可直接执行的完整方案（防守 + 第二轮 + fill + 可能的 SWITCH）。
    return { intents: allocationToIntents(combined, points), endState: current, decision };
  }
}
