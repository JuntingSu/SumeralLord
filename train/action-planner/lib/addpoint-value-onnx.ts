// 加点后宏观价值模型 ONNX 运行时：state[13] + target mean[37] + target max[37] -> logit。
import * as ort from 'onnxruntime-node';
import type { GameState } from '@dl/shared';
import { buildMacroPhase, MACRO_STATE_DIM, MACRO_TARGET_DIM } from './addpoint-macro.js';

interface ValueMeta {
  config: { dim: number; hidden: number };
  mean: number[];
  std: number[];
  metrics?: Record<string, unknown>;
}

export class OnnxValueAfterModel {
  private constructor(private readonly session: ort.InferenceSession, readonly meta: ValueMeta) {}

  static async load(onnxPath: string, metaPath?: string): Promise<OnnxValueAfterModel> {
    const resolved = metaPath ?? onnxPath.replace(/\.onnx$/i, '.json');
    const meta = JSON.parse(await (await import('node:fs/promises')).readFile(resolved, 'utf8')) as ValueMeta;
    const session = await ort.InferenceSession.create(onnxPath, {
      executionProviders: ['cpu'],
      intraOpNumThreads: 1,
      interOpNumThreads: 1,
    });
    return new OnnxValueAfterModel(session, meta);
  }

  async scoreState(state: GameState, seat: number): Promise<number> {
    const macro = buildMacroPhase(state, seat);
    return this.scoreMacro(macro.state, macro.target);
  }

  async scoreMacro(state: number[], target: Map<number, number[]>): Promise<number> {
    const count = Math.max(1, target.size);
    const mean = new Array(MACRO_TARGET_DIM).fill(0);
    const max = new Array(MACRO_TARGET_DIM).fill(0);
    for (const row of target.values()) {
      for (let i = 0; i < MACRO_TARGET_DIM; i++) {
        mean[i] += row[i];
        if (row[i] > max[i]) max[i] = row[i];
      }
    }
    for (let i = 0; i < MACRO_TARGET_DIM; i++) mean[i] /= count;
    const dim = MACRO_STATE_DIM + MACRO_TARGET_DIM * 2;
    const input = new Float32Array(dim);
    const raw = [...state, ...mean, ...max];
    for (let i = 0; i < dim; i++) {
      const z = (raw[i] - this.meta.mean[i]) / this.meta.std[i];
      input[i] = Math.max(-8, Math.min(8, z));
    }
    const out = await this.session.run({ x: new ort.Tensor('float32', input, [1, dim]) });
    return Number((out.logit.data as Float32Array)[0]);
  }
}
