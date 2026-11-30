// 临时：导出 ACTION 边界（ADD_POINT / 终局）的 value 特征行，用于检查 value 头在
// 训练分布（ACTION 中途）之外的边界状态上是否仍然有用。
// 用法: npx tsx action-planner/scripts/temp-diag-boundary-rows.ts <logsDir> <maxGames> <out.jsonl>
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { extractActionPhasesWithFinalFromText } from '../lib/replay.js';
import { outcomeForSeat, stateFeatures } from '../lib/teacher.js';

const input = process.argv[2];
const maxGames = Number(process.argv[3] ?? 40);
const output = process.argv[4];
if (!input || !output) throw new Error('usage: tsx temp-diag-boundary-rows.ts <logsDir> <maxGames> <out.jsonl>');

const files = readdirSync(input).filter((name) => /^game-.*\.jsonl$/.test(name)).sort().slice(0, maxGames);
const lines: string[] = [];
let kept = 0;
for (const file of files) {
  const extracted = extractActionPhasesWithFinalFromText(readFileSync(path.join(input, file), 'utf8'));
  if (!extracted) continue;
  for (const example of extracted.examples) {
    const value = outcomeForSeat(extracted.finalState, example.seat);
    if (value === null) continue;
    lines.push(JSON.stringify({
      gameId: example.gameId,
      phaseIndex: example.phaseIndex,
      seat: example.seat,
      phase: example.endState.phase,
      finished: example.endState.finished,
      value,
      stateFeatures: stateFeatures(example.endState, example.seat),
    }));
    kept++;
  }
}
writeFileSync(output, lines.length > 0 ? `${lines.join('\n')}\n` : '');
process.stdout.write(JSON.stringify({ games: files.length, rows: kept, output }) + '\n');
