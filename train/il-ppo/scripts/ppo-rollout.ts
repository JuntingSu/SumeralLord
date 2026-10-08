// ppo-rollout.ts — PPO 自对弈 rollout 主编排（多进程并行采集，§5.3 必需能力）
//
// 用法：
//   npx tsx il-ppo/scripts/ppo-rollout.ts [--model runs/ppo/weights/ppo.onnx] [--games 400] [--temp 1.0]
//       [--beta 0.9] [--threads 8] [--v1-ratio 0.3] [--v1-weights v45]
//       [--snapshot-dir runs/ppo/snapshots] [--out runs/ppo/rollout-000001] [--maps ../maps] [--seed 0]
//       [--log-json]
//
// 实现：按 --threads 个 tsx 子进程（spawn 与自身相同的 loader flags）分割局号并行采集，
// 每进程独立 ONNX 会话与随机源；子进程每局向 stdout 输出一行 JSON，主进程汇总。
//
// 对局模式（§5.4）：v1-ratio（默认 0.3）比例的局对固定 v1 对手，其余自对弈（对手 = 历史快照池
// 随机抽，池空则对自身）。细节见 ppo-rollout-worker.ts。
//
// 产物：
//   <out>/game-XXXXXX.feat + .rl  每局采样轨迹（IL cache 格式 v2 + GAE_CUT 标记）
//   <out>/ledger.jsonl            每局 reward ledger 分项 + shaping 总量（§5.1/§5.6 数据源）
//   <out>/logs/game-*.jsonl       （--log-json）v1 兼容回放日志
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { WorkerResult } from './ppo-rollout-worker.js';
import { WEIGHTS_DIR } from '../../v1/lib/paths.js';

function get(key: string): string | undefined {
  const i = process.argv.indexOf(`--${key}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const TRAIN_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ILPPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

const modelPath = get('model') ?? path.join(ILPPO_ROOT, 'runs', 'ppo', 'weights', 'ppo.onnx');
const mapsDir = get('maps') ?? path.join(TRAIN_ROOT, 'maps');
const outDir = get('out') ?? path.join(ILPPO_ROOT, 'runs', 'ppo', 'rollout-000001');
const games = Number(get('games') ?? '400');
const temp = Number(get('temp') ?? '1.0');
const beta = Number(get('beta') ?? '0.9'); // β 训练参数：训练启动时显式给出（§5.5）
const seed = Number(get('seed') ?? '0');
const threads = Number(get('threads') ?? '8'); // 多进程并行采集（§5.3 必需能力，默认 8）
const v1Ratio = Number(get('v1-ratio') ?? '0.3');
const v1Weights = get('v1-weights') ?? 'v45';
const snapshotDir = get('snapshot-dir') ?? path.join(ILPPO_ROOT, 'runs', 'ppo', 'snapshots');
const logJson = process.argv.includes('--log-json');

function chunk<T>(arr: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

async function main(): Promise<void> {
  const mapFiles = readdirSync(mapsDir).filter((f) => f.endsWith('.json')).sort();
  if (mapFiles.length === 0) throw new Error(`地图目录为空: ${mapsDir}`);
  if (v1Ratio > 0 && !existsSync(path.join(WEIGHTS_DIR, `${v1Weights}.json`))) {
    throw new Error(`v1 权重文件不存在: ${path.join(WEIGHTS_DIR, `${v1Weights}.json`)}`);
  }
  mkdirSync(outDir, { recursive: true });
  console.log(
    `[ppo-rollout] 模型=${modelPath} 地图=${mapFiles.length}张 局数=${games} temp=${temp} beta=${beta} ` +
      `threads=${threads} v1-ratio=${v1Ratio} 快照=${existsSync(snapshotDir) ? readdirSync(snapshotDir).filter((f) => f.endsWith('.onnx')).length : 0}个 out=${outDir}`,
  );

  const t0 = Date.now();
  const workerPath = path.join(ILPPO_ROOT, 'scripts', 'ppo-rollout-worker.ts');
  const baseArgs = [
    '--model', modelPath,
    '--maps', mapsDir,
    '--out', outDir,
    '--temp', String(temp),
    '--beta', String(beta),
    '--seed', String(seed),
    '--v1-ratio', String(v1Ratio),
    '--v1-weights', v1Weights,
    '--snapshot-dir', snapshotDir,
  ];
  if (logJson) baseArgs.push('--log-json');

  const results = new Map<number, WorkerResult>();
  const perWorker = Math.max(1, Math.ceil(games / threads));
  const chunksOfGames = chunk(Array.from({ length: games }, (_, i) => i), perWorker);

  await Promise.all(
    chunksOfGames.map(
      (gameList) =>
        new Promise<void>((resolve, reject) => {
          const child = spawn(process.execPath, [...process.execArgv, workerPath, '--start', String(gameList[0]), '--count', String(gameList.length), ...baseArgs], {
            stdio: ['ignore', 'pipe', 'inherit'],
          });
          let buf = '';
          child.stdout.on('data', (d: Buffer) => {
            buf += d.toString('utf8');
            let nl: number;
            while ((nl = buf.indexOf('\n')) >= 0) {
              const line = buf.slice(0, nl).trim();
              buf = buf.slice(nl + 1);
              if (!line) continue;
              try {
                const r = JSON.parse(line) as WorkerResult;
                results.set(r.g, r);
                const el = ((Date.now() - t0) / 1000).toFixed(0);
                console.log(`[ppo-rollout] 局 ${r.g}/${games - 1} 模式=${r.mode} 走完=${r.finished} 步数=${r.steps} 耗时=${el}s`);
              } catch {
                // 非 JSON 输出（调试日志）直接透传
                console.log(line);
              }
            }
          });
          child.on('error', reject);
          child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`采集子进程退出码 ${code}`))));
        }),
    ),
  );

  // reward ledger（§5.1）：按局号排序写回
  const sorted = Array.from({ length: games }, (_, g) => results.get(g)).filter((r): r is WorkerResult => !!r);
  if (sorted.length !== games) {
    console.error(`[ppo-rollout] 警告：只收到 ${sorted.length}/${games} 局结果`);
  }
  const lines = sorted.map((r) =>
    JSON.stringify({
      g: r.g,
      mode: r.mode,
      steps: r.steps,
      finished: r.finished,
      forced: r.forced,
      shapingPos: Math.round(r.shapingPos),
      shapingNeg: Math.round(r.shapingNeg),
      items: Object.fromEntries(Object.entries(r.items).map(([k, v]) => [k, Math.round(v)])),
    }),
  );
  const ledgerPath = path.join(outDir, 'ledger.jsonl');
  writeFileSync(ledgerPath, lines.join('\n') + '\n');
  console.log(`[ppo-rollout] ledger -> ${ledgerPath}（${sorted.length} 局）`);

  // §5.6 训练前测量数据：平均拍数 + 单局 shaping 总量分布
  const stepsArr = sorted.map((r) => r.steps);
  const posArr = sorted.map((r) => r.shapingPos);
  const mean = (a: number[]): number => a.reduce((s, v) => s + v, 0) / Math.max(1, a.length);
  const median = (a: number[]): number => {
    const b = [...a].sort((x, y) => x - y);
    return b.length % 2 ? b[(b.length - 1) / 2] : (b[b.length / 2 - 1] + b[b.length / 2]) / 2;
  };
  const totalSteps = stepsArr.reduce((s, v) => s + v, 0);
  console.log('==================== PPO rollout 完成 ====================');
  console.log(`局数=${sorted.length} 总拍数=${totalSteps} 平均步数=${mean(stepsArr).toFixed(1)} 中位=${median(stepsArr)}`);
  console.log(`单局正项 shaping 总和: 均值=${Math.round(mean(posArr))} 中位=${Math.round(median(posArr))} 最大=${Math.round(Math.max(...posArr))}`);
  console.log(`产物目录 ${outDir}`);
}

main().catch((err) => {
  console.error('[ppo-rollout] 失败:', err);
  process.exit(1);
});
