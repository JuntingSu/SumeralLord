// annotations-to-samples.ts — 阶段 0 数据管线②：人类加点标注 → 加点头 BC 样本（执行规格 §1.2/§4.3）
// 核心归约逻辑在 lib/annotations.ts（可单测）；本脚本只做目录 IO。
//
// 用法：npx tsx v3/scripts/annotations-to-samples.ts [--out ../runs/pretrain/human-addpt]
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { questionToSamples, type LabeledQuestion } from '../lib/annotations.js';
import { writeSamplesBinary } from '../lib/sampleio.js';
import { HUMAN_ADDPT_DIR, LABELED_DIR } from '../lib/paths.js';

function get(key: string): string | undefined {
  const i = process.argv.indexOf(`--${key}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const srcDir = get('dir') ?? LABELED_DIR;
const outDir = get('out') ?? HUMAN_ADDPT_DIR;

async function main(): Promise<void> {
  if (!existsSync(srcDir)) throw new Error(`labeled 目录不存在：${srcDir}`);
  const files = readdirSync(srcDir).filter((f) => f.endsWith('.json')).sort();

  mkdirSync(outDir, { recursive: true });
  for (const f of readdirSync(outDir)) rmSync(path.join(outDir, f), { force: true });

  let questions = 0;
  let samples = 0;
  let skipped = 0;
  for (const f of files) {
    let q: LabeledQuestion;
    try {
      q = JSON.parse(readFileSync(path.join(srcDir, f), 'utf8')) as LabeledQuestion;
    } catch {
      skipped++;
      continue;
    }
    const conv = questionToSamples(q);
    if (!conv) {
      skipped++;
      continue;
    }
    writeSamplesBinary(outDir, `human-${q.id}`, conv);
    questions++;
    samples += conv.length;
  }
  console.log(`[annotations-to-samples] 完成：${questions} 题 / ${samples} 条加点头样本 → ${outDir}（跳过 ${skipped}）`);
}

main().catch((e) => {
  console.error('[annotations-to-samples] 失败：', e);
  process.exit(1);
});
