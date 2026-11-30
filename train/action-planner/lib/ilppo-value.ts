// il-ppo 空间价值适配器：给 ADD_POINT 搜索教师提供“看得见落点”的价值。
// 只用 value 输出；候选/策略输出忽略。
import * as ort from 'onnxruntime-node';
import type { GameState } from '@dl/shared';
import { ILPPOEnv } from '../../il-ppo/env/env.js';
import {
  CAND_CAP,
  CAND_DIM,
  EVENT_CAP,
  EVENT_DIM,
  FORCE_CAP,
  FORCE_DIM,
  NET_CAP,
  NET_FEATURES,
  PAD_COLS,
  PAD_ROWS,
  PREV_DIM,
  SCALAR_DIM,
  SPATIAL_CHANNELS,
} from '../../il-ppo/env/format.js';

export class ILPPOValue {
  private constructor(private readonly session: ort.InferenceSession) {}

  static async load(file: string): Promise<ILPPOValue> {
    const session = await ort.InferenceSession.create(file, {
      executionProviders: ['cpu'],
      intraOpNumThreads: 1,
      interOpNumThreads: 1,
    });
    return new ILPPOValue(session);
  }

  async values(states: GameState[], seat: number): Promise<number[]> {
    if (states.length === 0) return [];
    const scalar = new Float32Array(states.length * SCALAR_DIM);
    const force = new Float32Array(states.length * FORCE_CAP * FORCE_DIM);
    const net = new Float32Array(states.length * NET_CAP * NET_FEATURES);
    const spatial = new Float32Array(states.length * SPATIAL_CHANNELS * PAD_ROWS * PAD_COLS);
    const events = new Float32Array(states.length * EVENT_CAP * EVENT_DIM);
    const prev = new Float32Array(states.length * PREV_DIM);
    const cand = new Float32Array(states.length * CAND_CAP * CAND_DIM);

    states.forEach((state, index) => {
      const env = ILPPOEnv.fromState(state);
      const observation = env.observe();
      const obs = observation.obs;
      scalar.set(obs.scalar, index * SCALAR_DIM);
      force.set(obs.force, index * FORCE_CAP * FORCE_DIM);
      net.set(obs.net, index * NET_CAP * NET_FEATURES);
      spatial.set(obs.spatial, index * SPATIAL_CHANNELS * PAD_ROWS * PAD_COLS);
      events.set(obs.events, index * EVENT_CAP * EVENT_DIM);
      prev.set(obs.prev, index * PREV_DIM);
      cand.set(obs.cand, index * CAND_CAP * CAND_DIM);
    });
    void seat;
    const output = await this.session.run({
      scalar: new ort.Tensor('float32', scalar, [states.length, 1, SCALAR_DIM]),
      force: new ort.Tensor('float32', force, [states.length, 1, FORCE_CAP, FORCE_DIM]),
      net: new ort.Tensor('float32', net, [states.length, 1, NET_CAP, NET_FEATURES]),
      spatial: new ort.Tensor('float32', spatial, [states.length, 1, SPATIAL_CHANNELS, PAD_ROWS, PAD_COLS]),
      events: new ort.Tensor('float32', events, [states.length, 1, EVENT_CAP, EVENT_DIM]),
      prev: new ort.Tensor('float32', prev, [states.length, 1, PREV_DIM]),
      cand: new ort.Tensor('float32', cand, [states.length, 1, CAND_CAP, CAND_DIM]),
    });
    const value = output.value.data as Float32Array;
    const out: number[] = [];
    for (let i = 0; i < states.length; i++) out.push(value[i] ?? 0);
    return out;
  }
}
