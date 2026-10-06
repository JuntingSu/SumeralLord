// extract-v1-values.ts — 阶段 0 数据管线③：v1 日志 → E_te 价值蒸馏样本（执行规格 §1.1）
//
// 重放 v1 自对弈日志，每个势力每回合结束收集一条价值样本：
//   E_te(回合末局面, 该回合开始局面, 视角, v65 权重) → z = tanh(E_te / K)（tanh 压缩，K 可调）。
// 编码：以该势力为视角锚点（currentSeat/phase 覆盖为 ACTION——局面内容不变，CLS 视角一致），
//   与自对弈 z 的"行动方视角"语义对齐；legal = []（纯价值样本，训练时跳过策略损失）。
// 产物为 v3 二进制样本，供 train.py 加载。
//
// 用法：npx tsx v3/scripts/extract-v1-values.ts [--dir ../v1/runs/logs] [--tail-ratio 0.6]
//       [--weights ../v1/runs/weights/v65.json] [--ete-scale 100] [--max-samples 300000] [--out ...]
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { applyIntent, initState } from '@dl/shared';
import type { GameState } from '@dl/shared';
import { evalTe } from '@dl/train';
import type { TeWeights } from '@dl/train';
import { encodeState } from '../lib/encode.js';
import { parseLogText } from '../lib/logparse.js';
import type { TrainSample } from '../lib/driver.js';
import { writeSamplesBinary } from '../lib/sampleio.js';
import { TRAIN_ROOT, V1_VALUES_DIR } from '../lib/paths.js';

function get(key: string): string | undefined {
  const i = process.argv.indexOf(`--${key}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const srcDir = get('dir') ?? path.join(TRAIN_ROOT, 'v1', 'runs', 'logs');
const outDir = get('out') ?? V1_VALUES_DIR;
const tailRatio = Number(get('tail-ratio') ?? '0.6');
const eteScale = Number(get('ete-scale') ?? '100');
const maxSamples = Number(get('max-samples') ?? '300000');
const weightsPath = get('weights') ?? path.join(TRAIN_ROOT, 'v1', 'runs', 'weights', 'v65.json');

/** 重放一局：每势力每回合末一条价值样本（E_te 双快照 → tanh 压缩） */
function logToSamples(text: string, weights: TeWeights): { gameId: string; samples: TrainSample[] } | null {
  const parsed = parseLogText(text);
  if (!parsed) return null;
  const { start, intents } = parsed;

  let state = initState({
    map: start.map,
    seatAssignments: start.seatAssignments,
    timeSettings: start.timeSettings,
    seed: start.seed,
  }).state;

  /** 各势力当前回合 ACTION 开始局面（双快照的"回合初"；状态不可变，存引用即可） */
  const turnStart = new Map<number, GameState>();
  if (state.phase === 'ACTION') turnStart.set(state.currentSeat, state);

  const out: TrainSample[] = [];
  for (const item of intents) {
    const prevSeat = state.currentSeat;
    const r = applyIntent(state, { actor: { kind: 'PLAYER', seat: item.fromSeat }, intent: item.intent });
    if (!r.ok) continue;
    state = r.state;
    if (state.phase !== 'ACTION') continue;
    // 上家回合结束（行动方切换回 ACTION）→ 收集上家的回合末价值样本
    if (state.currentSeat !== prevSeat) {
      const endSeat = prevSeat;
      const startState = turnStart.get(endSeat);
      if (startState) {
        const te = evalTe(state, startState, endSeat, weights);
        const view: GameState = { ...state, currentSeat: endSeat, phase: 'ACTION' }; // 视角锚点
        const enc = encodeState(view);
        out.push({
          gameId: `v1-${start.gameId}`,
          mapId: `v1-${start.map.id ?? 'unknown'}`,
          turn: state.turn,
          seat: endSeat,
          phase: 'ACTION',
          nTiles: state.tiles.length,
          rows: state.rows,
          columns: state.columns,
          cls: enc.cls,
          tiles: enc.tiles,
          pi: [], // 纯价值样本：无合法动作
          z: Math.tanh(te / eteScale),
        });
      }
    }
    turnStart.set(state.currentSeat, state); // 新回合开始（覆盖）
  }
  return out.length > 0 ? { gameId: start.gameId, samples: out } : null;
}

async function main(): Promise<void> {
  if (!existsSync(srcDir)) throw new Error(`v1 日志目录不存在：${srcDir}`);
  // v1 权重文件格式：{ version, weights: { mid, late } }（weights.ts 的 WeightRecord）
  const record = JSON.parse(readFileSync(weightsPath, 'utf8')) as { weights: TeWeights };
  const weights = record.weights;
  const files = readdirSync(srcDir).filter((f) => f.endsWith('.jsonl')).sort();
  const n = Math.max(1, Math.floor(files.length * tailRatio));
  const tail = files.slice(-n);

  mkdirSync(outDir, { recursive: true });
  for (const f of readdirSync(outDir)) rmSync(path.join(outDir, f), { force: true });

  let games = 0;
  let samples = 0;
  let skipped = 0;
  const teValues: number[] = [];
  for (const f of tail) {
    const text = readFileSync(path.join(srcDir, f), 'utf8');
    const conv = logToSamples(text, weights);
    if (!conv) {
      skipped++;
      continue;
    }
    for (const s of conv.samples) teValues.push(s.z);
    writeSamplesBinary(outDir, `v1-${conv.gameId}`, conv.samples);
    games++;
    samples += conv.samples.length;
    if (samples >= maxSamples) break;
  }
  if (teValues.length > 0) {
    const min = Math.min(...teValues);
    const max = Math.max(...teValues);
    const mean = teValues.reduce((a, b) => a + b, 0) / teValues.length;
    console.log(
      `[extract-v1-values] E_te 蒸馏值（tanh(·/${eteScale})）分布：min ${min.toFixed(3)} / max ${max.toFixed(3)} / mean ${mean.toFixed(3)}（共 ${teValues.length} 条；饱和比例 ≈ ${(teValues.filter((v) => Math.abs(v) > 0.95).length / teValues.length * 100).toFixed(1)}%——过高则调大 --ete-scale）`,
    );
  }
  console.log(`[extract-v1-values] 完成：${games} 局 / ${samples} 条价值样本 → ${outDir}（跳过 ${skipped} 局；权重 ${weightsPath}）`);
}

main().catch((e) => {
  console.error('[extract-v1-values] 失败：', e);
  process.exit(1);
});
