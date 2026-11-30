import * as ort from 'onnxruntime-node';
import type { GameState } from '@dl/shared';
import { candidateFeatures, stateFeatures } from './teacher.js';
import type { ActionCandidate, PlannerObservation, PolicyModel } from './types.js';

export class OnnxActionPolicy implements PolicyModel {
  private constructor(private readonly session: ort.InferenceSession) {}

  static async load(file: string): Promise<OnnxActionPolicy> {
    const session = await ort.InferenceSession.create(file, {
      executionProviders: ['cpu'],
      intraOpNumThreads: 1,
      interOpNumThreads: 1,
    });
    return new OnnxActionPolicy(session);
  }

  async choose(observation: PlannerObservation): Promise<number> {
    const states = Float32Array.from(stateFeatures(observation.state, observation.seat));
    const candidates = observation.candidates.flatMap((candidate) => candidateFeatures(observation.state, candidate));
    const mask = new Uint8Array(observation.candidates.length).fill(1);
    const output = await this.session.run({
      states: new ort.Tensor('float32', states, [1, states.length]),
      candidates: new ort.Tensor('float32', candidates, [1, observation.candidates.length, 17]),
      mask: new ort.Tensor('bool', mask, [1, observation.candidates.length]),
    });
    const logits = output.logits.data as Float32Array;
    let best = -1;
    let bestValue = -Infinity;
    for (let i = 0; i < observation.candidates.length; i++) {
      if (logits[i] > bestValue) {
        bestValue = logits[i];
        best = i;
      }
    }
    return best;
  }

  /**
   * 批量结果价值（value 头）。候选输入用 1 个全 mask 的占位即可：
   * value 分支只依赖 state embedding，候选 logits 会被 mask 成 -1e9 且不影响 value。
   */
  async values(states: GameState[], seat: number): Promise<number[]> {
    if (states.length === 0) return [];
    const stateDim = stateFeatures(states[0], seat).length;
    const flat = new Float32Array(states.length * stateDim);
    states.forEach((state, index) => { flat.set(stateFeatures(state, seat), index * stateDim); });
    const candidateDim = 17;
    const candidates = new Float32Array(states.length * candidateDim);
    const mask = new Uint8Array(states.length).fill(0);
    const output = await this.session.run({
      states: new ort.Tensor('float32', flat, [states.length, stateDim]),
      candidates: new ort.Tensor('float32', candidates, [states.length, 1, candidateDim]),
      mask: new ort.Tensor('bool', mask, [states.length, 1]),
    });
    return Array.from(output.value.data as Float32Array);
  }
}
