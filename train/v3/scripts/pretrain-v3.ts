// pretrain-v3.ts — 阶段 0 数据管线串联：三个转换器顺序执行 + 样本合并（执行规格 §1.1）
//
// 1. extract-v1-actions.ts    v1 日志 → 行动头 BC 样本（v1 动作 one-hot + 终局标签）
// 2. extract-v1-values.ts     v1 日志 → E_te 价值蒸馏样本（tanh 压缩）
// 3. annotations-to-samples.ts 人类加点标注 → 加点头 BC 样本（z = NaN）
// 4. 合并子目录 .bin 到 runs/pretrain/（文件名前缀 v1-/human- 不冲突）
//
// 随后训练命令（Python 侧，训练环节由人工执行）：
//   python v3/python/train.py --samples-dir v3/runs/pretrain --epochs 3 \
//     --out v3/runs/weights/checkpoint-preheat.pt
//
// 用法：npx tsx v3/scripts/pretrain-v3.ts [--tail-ratio 0.6] [--ete-scale 100] [--max-actions 500000]
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HUMAN_ADDPT_DIR, PRETRAIN_DIR, V1_ACTIONS_DIR, V1_VALUES_DIR } from '../lib/paths.js';

const v3Root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function run(script: string, extra: string[]): void {
  const p = path.join(v3Root, 'scripts', script);
  const args = ['tsx', p, ...extra];
  console.log(`\n=== ${script} ${extra.join(' ')} ===`);
  const r = spawnSync('npx', args, { stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.status !== 0) {
    console.error(`[pretrain-v3] ${script} 失败（exit ${r.status}），中止`);
    process.exit(r.status ?? 1);
  }
}

const tailRatio = arg('tail-ratio') ?? '0.6';
const eteScale = arg('ete-scale') ?? '100';
const maxActions = arg('max-actions') ?? '500000';

run('extract-v1-actions.ts', [`--tail-ratio ${tailRatio}`, `--max-samples ${maxActions}`]);
run('extract-v1-values.ts', [`--tail-ratio ${tailRatio}`, `--ete-scale ${eteScale}`]);
run('annotations-to-samples.ts', []);

// 合并三个子目录的 .bin 到 pretrain 根（前缀 v1-actions/v1-values/human 不冲突）
mkdirSync(PRETRAIN_DIR, { recursive: true });
for (const f of readdirSync(PRETRAIN_DIR)) {
  if (f.endsWith('.bin')) rmSync(path.join(PRETRAIN_DIR, f), { force: true });
}
let merged = 0;
for (const sub of [V1_ACTIONS_DIR, V1_VALUES_DIR, HUMAN_ADDPT_DIR]) {
  for (const f of readdirSync(sub)) {
    if (!f.endsWith('.bin')) continue;
    copyFileSync(path.join(sub, f), path.join(PRETRAIN_DIR, f));
    merged++;
  }
}
console.log(`[pretrain-v3] 合并 ${merged} 个样本文件 → ${PRETRAIN_DIR}`);

console.log('\n[pretrain-v3] 数据管线完成。训练命令（训练环节）：');
console.log('  python v3/python/train.py --samples-dir v3/runs/pretrain --epochs 3 --out v3/runs/weights/checkpoint-preheat.pt');
