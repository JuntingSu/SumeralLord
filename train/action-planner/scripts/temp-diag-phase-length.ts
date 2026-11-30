// 临时诊断：ACTION 阶段长度的分布（纯 replay，不跑搜索）。
// 用法: npx tsx action-planner/scripts/temp-diag-phase-length.ts <logsDir> <maxGames>
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { extractActionPhasesFromText } from '../lib/replay.js';

const input = process.argv[2];
const maxGames = Number(process.argv[3] ?? 20);
if (!input) throw new Error('usage: tsx temp-diag-phase-length.ts <logsDir> <maxGames>');
const files = readdirSync(input).filter((name) => /^game-.*\.jsonl$/.test(name)).sort().slice(0, maxGames);
const buckets = new Map<number, number>();
let phases = 0;
let intents = 0;
let max = 0;
for (const file of files) {
  const examples = extractActionPhasesFromText(readFileSync(path.join(input, file), 'utf8')) ?? [];
  for (const example of examples) {
    const length = example.rawIntents.length;
    phases++;
    intents += length;
    max = Math.max(max, length);
    const bucket = length <= 8 ? length : length <= 16 ? 16 : length <= 32 ? 32 : 99;
    buckets.set(bucket, (buckets.get(bucket) ?? 0) + 1);
  }
}
const sorted = [...buckets.entries()].sort((a, b) => a[0] - b[0]);
console.log(JSON.stringify({
  games: files.length,
  phases,
  avgLength: intents / Math.max(1, phases),
  maxLength: max,
  histogram: Object.fromEntries(sorted.map(([bucket, count]) => [bucket <= 8 ? `${bucket}` : bucket === 99 ? '33+' : `9-${bucket}`, count])),
}) + '\n');
