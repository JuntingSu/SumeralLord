// 为已有教师 pair 数据补宏特征。
// 输入：原始 game-*.jsonl + 教师 teacher-pairs*.jsonl（只用于确定需要哪些 g/t/s）
// 输出：{g,t,s,state:[MACRO_STATE_DIM],targets:{tile:[MACRO_TARGET_DIM]}} NDJSON
//
// 用法:
//   tsx action-planner/scripts/extract-addpoint-macro.ts <logsDir> <teacherJsonl> <out.jsonl> [shard] [shards] [maxPhases]
import { createReadStream, createWriteStream, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { extractAddPointPhasesWithFinal } from '../lib/addpoint.js';
import { applyAllocationIntents, defenseOnlyAllocation } from '../lib/addpoint-pair.js';
import { buildMacroPhase } from '../lib/addpoint-macro.js';
import { parseLogText } from '../../il-ppo/env/env.js';

const logsDir = process.argv[2];
const teacherJsonl = process.argv[3];
const output = process.argv[4];
if (!logsDir || !teacherJsonl || !output) {
  throw new Error('usage: extract-addpoint-macro.ts <logsDir> <teacherJsonl> <out.jsonl> [shard] [shards] [maxPhases]');
}
const shard = Number(process.argv[5] ?? '0');
const shards = Math.max(1, Number(process.argv[6] ?? '1'));
const maxPhases = Number(process.argv[7] ?? 'Infinity');

const keys = new Set<string>();
const gameIds = new Set<string>();
const teacherCounts = new Map<string, number>();
for await (const line of readline.createInterface({ input: createReadStream(teacherJsonl), crlfDelay: Infinity })) {
  if (!line) continue;
  const row = JSON.parse(line) as { g: string; t: number; s: number };
  const key = `${row.g}|${row.t}|${row.s}`;
  keys.add(key);
  gameIds.add(row.g);
  teacherCounts.set(key, (teacherCounts.get(key) ?? 0) + 1);
}

const files = readdirSync(logsDir)
  .filter((name) => /^game-.*\.jsonl$/.test(name))
  .sort()
  .map((name) => path.join(logsDir, name))
  .filter((_, index) => index % shards === shard);

const out = createWriteStream(output, { encoding: 'utf8' });
const stats = {
  teacherKeys: keys.size,
  files: files.length,
  gamesMatched: 0,
  phases: 0,
  written: 0,
  missing: 0,
  elapsedSec: 0,
};
const started = Date.now();

for (const file of files) {
  if (stats.written >= maxPhases) break;
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    continue;
  }
  const firstLineEnd = text.indexOf(String.fromCharCode(10));
  const firstLine = firstLineEnd >= 0 ? text.slice(0, firstLineEnd) : text;
  let gameId = '';
  try {
    const start = JSON.parse(firstLine) as { gameId?: string };
    gameId = start.gameId ?? '';
  } catch {
    continue;
  }
  if (!gameIds.has(gameId)) continue;
  const parsed = parseLogText(text);
  if (!parsed) continue;
  stats.gamesMatched++;
  const examples = extractAddPointPhasesWithFinal(parsed).examples;
  for (const example of examples) {
    if (stats.written >= maxPhases) break;
    const key = `${gameId}|${example.turn}|${example.seat}`;
    const expected = teacherCounts.get(key) ?? 0;
    if (expected === 0) continue;
    stats.phases++;
    try {
      const defense = defenseOnlyAllocation(example.startState, example.seat);
      const afterDefense = applyAllocationIntents(example.startState, example.seat, defense);
      if (afterDefense.finished || afterDefense.currentSeat !== example.seat || afterDefense.phase !== 'ADD_POINT') {
        stats.missing++;
        continue;
      }
      const macro = buildMacroPhase(afterDefense, example.seat);
      const targets: Record<string, number[]> = {};
      for (const [tile, features] of macro.target) targets[String(tile)] = features;
      out.write(`${JSON.stringify({
        g: gameId,
        t: example.turn,
        s: example.seat,
        state: macro.state,
        targets,
        stats: macro.stats,
      })}\n`);
      stats.written++;
    } catch (error) {
      stats.missing++;
      process.stderr.write(`${file} phase ${example.phaseIndex}: ${String(error)}\n`);
    }
  }
}

out.end();
out.on('finish', () => {
  stats.elapsedSec = Math.round((Date.now() - started) / 1000);
  process.stdout.write(`${JSON.stringify(stats)}\n`);
});
