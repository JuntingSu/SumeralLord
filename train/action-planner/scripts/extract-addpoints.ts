// 提取 ADD_POINT 阶段级 BC 数据：局面特征 + 每目标特征 + 最终分配标签。
// 用法:
//   npx tsx action-planner/scripts/extract-addpoints.ts <logsDir|file> <out.jsonl> [shardIndex] [shardCount] [maxGames] [turnMax]
// 产物为 NDJSON；标签 = 阶段内所有 ADD_POINT 合并后的“每兵最终点数”。
import { createWriteStream, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import {
  addPointStateFeatures,
  addPointTargetFeatures,
  buildAddPointContext,
  extractAddPointPhasesWithFinal,
} from '../lib/addpoint.js';
import { parseLogText } from '../../il-ppo/env/env.js';

const input = process.argv[2];
const output = process.argv[3];
if (!input || !output) {
  throw new Error('usage: extract-addpoints.ts <logsDir|file> <out.jsonl> [shardIndex] [shardCount] [maxGames] [turnMax]');
}
const shardIndex = Number(process.argv[4] ?? '0');
const shardCount = Math.max(1, Number(process.argv[5] ?? '1'));
const maxGames = Number(process.argv[6] ?? 'Infinity');
const turnMax = Number(process.argv[7] ?? '20');

const files = (() => {
  const st = statSync(input);
  if (!st.isDirectory()) return [input];
  return readdirSync(input)
    .filter((name) => /^game-.*\.jsonl$/.test(name))
    .sort()
    .map((name) => path.join(input, name));
})();

const selected = files.filter((_, index) => index % shardCount === shardIndex).slice(0, maxGames);
const out = createWriteStream(output, { encoding: 'utf8' });

const stats = {
  shardIndex,
  shardCount,
  files: selected.length,
  games: 0,
  parseFails: 0,
  phases: 0,
  kept: 0,
  rejected: 0,
  incomplete: 0,
  zeroPoints: 0,
  zeroTargets: 0,
  turnSkip: 0,
  finishedGames: 0,
  pointsSum: 0,
  targetsSum: 0,
  labelSum: 0,
  leftoverSum: 0,
  maxPoints: 0,
  maxTargets: 0,
  maxAmount: 0,
  output,
};

for (const file of selected) {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    stats.parseFails++;
    continue;
  }
  const parsed = parseLogText(text);
  if (!parsed) {
    stats.parseFails++;
    continue;
  }
  stats.games++;
  const extraction = extractAddPointPhasesWithFinal(parsed);
  if (extraction.finalState.finished) stats.finishedGames++;
  for (const example of extraction.examples) {
    stats.phases++;
    if (!example.complete) {
      stats.incomplete++;
      continue;
    }
    if (example.rejected) {
      stats.rejected++;
      continue;
    }
    if (example.pointsAtStart <= 0) {
      stats.zeroPoints++;
      continue;
    }
    if (example.targetTiles.length === 0) {
      stats.zeroTargets++;
      continue;
    }
    if (example.turn > turnMax) {
      stats.turnSkip++;
      continue;
    }
    const ctx = buildAddPointContext(example.startState, example.seat);
    const stateFeatures = addPointStateFeatures(ctx);
    const targetFeatures = ctx.targetInfo.map((info) => addPointTargetFeatures(ctx, info));
    const amounts = example.amounts.map((amount) => Math.max(0, Math.min(128, amount)));
    const labelSum = amounts.reduce((sum, amount) => sum + amount, 0);
    stats.kept++;
    stats.pointsSum += example.pointsAtStart;
    stats.targetsSum += example.targetTiles.length;
    stats.labelSum += labelSum;
    stats.leftoverSum += example.leftover;
    stats.maxPoints = Math.max(stats.maxPoints, example.pointsAtStart);
    stats.maxTargets = Math.max(stats.maxTargets, example.targetTiles.length);
    stats.maxAmount = Math.max(stats.maxAmount, ...amounts);
    out.write(
      `${JSON.stringify({
        g: example.gameId,
        p: example.phaseIndex,
        s: example.seat,
        t: example.turn,
        P: example.pointsAtStart,
        L: example.leftover,
        V: example.value,
        S: stateFeatures,
        T: example.targetTiles,
        F: targetFeatures,
        A: amounts,
      })}\n`,
    );
  }
}

out.end();
out.on('finish', () => {
  process.stdout.write(`${JSON.stringify(stats)}\n`);
});
