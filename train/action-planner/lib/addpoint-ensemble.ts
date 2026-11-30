// 两个加点方案的宏观价值重排：
//   primary = v3+macro pair 策略
//   secondary = 旧 v3 pair 策略
//   value = 加点后宏观价值模型
// 选择 value 更高的完整方案；仍只执行一个方案，不做在线搜索。
import * as ort from 'onnxruntime-node';
import { applyIntent } from '@dl/shared';
import type { GameState, PlayerIntent } from '@dl/shared';
import { buildMacroPhase, MACRO_STATE_DIM, MACRO_TARGET_DIM } from './addpoint-macro.js';
import { OnnxAddPointPairPolicy, type PairDecision } from './addpoint-pair-onnx.js';

interface ValueMeta {
  config: { dim: number; hidden: number };
  mean: number[];
  std: number[];
  metrics?: Record<string, unknown>;
}

export interface EnsemblePlan {
  intents: PlayerIntent[];
  endState: GameState;
  decision: PairDecision;
  chosen: 'primary' | 'secondary';
  valuePrimary: number;
  valueSecondary: number;
}

function planWithoutSwitch(state: GameState, seat: number, intents: PlayerIntent[]): GameState {
  let current = state;
  for (const intent of intents) {
    if (intent.intentType === 'SWITCH_PHASE') continue;
    if (current.finished || current.currentSeat !== seat || current.phase !== 'ADD_POINT') break;
    const result = applyIntent(current, { actor: { kind: 'PLAYER', seat }, intent });
    if (!result.ok) break;
    current = result.state;
  }
  return current;
}

export class OnnxAddPointEnsemblePolicy {
  private constructor(
    private readonly primary: OnnxAddPointPairPolicy,
    private readonly secondary: OnnxAddPointPairPolicy,
    private readonly value: ort.InferenceSession,
    readonly valueMeta: ValueMeta,
  ) {}

  static async load(primaryOnnx: string, secondaryOnnx: string, valueOnnx: string): Promise<OnnxAddPointEnsemblePolicy> {
    const primary = await OnnxAddPointPairPolicy.load(primaryOnnx);
    const secondary = await OnnxAddPointPairPolicy.load(secondaryOnnx);
    const metaPath = valueOnnx.replace(/\.onnx$/i, '.json');
    const meta = JSON.parse(await (await import('node:fs/promises')).readFile(metaPath, 'utf8')) as ValueMeta;
    const session = await ort.InferenceSession.create(valueOnnx, {
      executionProviders: ['cpu'],
      intraOpNumThreads: 1,
      interOpNumThreads: 1,
    });
    return new OnnxAddPointEnsemblePolicy(primary, secondary, session, meta);
  }

  private async score(state: GameState, seat: number): Promise<number> {
    const macro = buildMacroPhase(state, seat);
    const targets = [...macro.target.values()];
    const count = Math.max(1, targets.length);
    const mean = new Array(MACRO_TARGET_DIM).fill(0);
    const max = new Array(MACRO_TARGET_DIM).fill(0);
    for (const row of targets) {
      for (let i = 0; i < MACRO_TARGET_DIM; i++) {
        mean[i] += row[i];
        if (row[i] > max[i]) max[i] = row[i];
      }
    }
    for (let i = 0; i < MACRO_TARGET_DIM; i++) mean[i] /= count;
    const raw = [...macro.state, ...mean, ...max];
    const input = new Float32Array(MACRO_STATE_DIM + MACRO_TARGET_DIM * 2);
    for (let i = 0; i < input.length; i++) {
      const z = (raw[i] - this.valueMeta.mean[i]) / this.valueMeta.std[i];
      input[i] = Math.max(-8, Math.min(8, z));
    }
    const out = await this.value.run({
      x: new ort.Tensor('float32', input, [1, input.length]),
    });
    return Number((out.logit.data as Float32Array)[0]);
  }

  async planWithFill(state: GameState, seat: number = state.currentSeat): Promise<EnsemblePlan> {
    const primary = await this.primary.planWithFill(state, seat);
    const secondary = await this.secondary.planWithFill(state, seat);
    const primaryBeforeSwitch = planWithoutSwitch(state, seat, primary.intents);
    const secondaryBeforeSwitch = planWithoutSwitch(state, seat, secondary.intents);
    const valuePrimary = await this.score(primaryBeforeSwitch, seat);
    const valueSecondary = await this.score(secondaryBeforeSwitch, seat);
    const chosen = valuePrimary >= valueSecondary ? 'primary' : 'secondary';
    const plan = chosen === 'primary' ? primary : secondary;
    return {
      intents: [...plan.intents],
      endState: plan.endState,
      decision: plan.decision,
      chosen,
      valuePrimary,
      valueSecondary,
    };
  }
}

