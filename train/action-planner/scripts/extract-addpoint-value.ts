// 生成价值模型的“加点后”宏特征。
// 输入：原始日志 + 教师 pair JSONL（取 y=1 的教师选择，重建第二轮分配）。
// 输出：{g,t,s,value,state,targets}；value 来自该局最终胜负（未完成局为 null）。
//
// 用法:
//   tsx action-planner/scripts/extract-addpoint-value.ts <logsDir> <teacherJsonl> <out.jsonl> [shard] [shards] [maxPhases]
import { createReadStream, createWriteStream, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { extractAddPointPhasesWithFinal } from '../lib/addpoint.js';
import { applyAllocationIntents, defenseOnlyAllocation } from '../lib/addpoint-pair.js';
import { exposedFill } from '../lib/addpoint-teacher.js';
import { buildMacroPhase } from '../lib/addpoint-macro.js';
import { parseLogText } from '../../il-ppo/env/env.js';

const logsDir = process.argv[2];
const teacherJsonl = process.argv[3];
const output = process.argv[4];
if (!logsDir || !teacherJsonl || !output) {
  throw new Error('usage: extract-addpoint-value.ts <logsDir> <teacherJsonl> <out.jsonl> [shard] [shards] [maxPhases]');
}
const shard = Number(process.argv[5] ?? '0');
const shards = Math.max(1, Number(process.argv[6] ?? '1'));
const maxPhases = Number(process.argv[7] ?? 'Infinity');

type Chosen = { tile: number; target: number; base: number; extra: number };
const chosenByKey = new Map<string, Chosen[]>();
const gameIds = new Set<string>();
for await (const line of readline.createInterface({ input: createReadStream(teacherJsonl), crlfDelay: Infinity })) {
  if (!line) continue;
  const row = JSON.parse(line) as {
    g: string;
    t: number;
    s: number;
    records: Array<{ tile: number; target: number; features: number[]; y: number; extra: number }>;
  };
  const key = `${row.g}|${row.t}|${row.s}`;
  gameIds.add(row.g);
  const chosen: Chosen[] = [];
  for (const record of row.records) {
    if (record.y !== 1) continue;
    chosen.push({
      tile: record.tile,
      target: record.target,
      base: Math.max(0, Math.round(record.features[1] * 32)),
      extra: Math.max(0, Math.min(4, record.extra)),
    });
  }
  chosenByKey.set(key, chosen);
}

const files = readdirSync(logsDir)
  .filter((name) => /^game-.*\.jsonl$/.test(name))
  .sort()
  .map((name) => path.join(logsDir, name))
  .filter((_, index) => index % shards === shard);

const out = createWriteStream(output, { encoding: 'utf8' });
const stats = {
  teacherKeys: chosenByKey.size,
  files: files.length,
  gamesMatched: 0,
  phases: 0,
  written: 0,
  noChosen: 0,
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
    const chosen = chosenByKey.get(key);
    if (!chosen) continue;
    stats.phases++;
    try {
      const defense = defenseOnlyAllocation(example.startState, example.seat);
      let state = applyAllocationIntents(example.startState, example.seat, defense);
      if (state.finished || state.currentSeat !== example.seat || state.phase !== 'ADD_POINT') {
        stats.missing++;
        continue;
      }
      const allocation = new Map<number, number>();
      for (const item of chosen) {
        if (item.base + item.extra <= 0) continue;
        allocation.set(item.tile, (allocation.get(item.tile) ?? 0) + item.base + item.extra);
      }
      if (allocation.size === 0) {
        stats.noChosen++;
        continue;
      }
      state = applyAllocationIntents(state, example.seat, allocation);
      if (!state.finished && state.currentSeat === example.seat && state.phase === 'ADD_POINT') {
        const fill = exposedFill(state, example.seat);
        if (fill.size > 0) state = applyAllocationIntents(state, example.seat, fill);
      }
      const macro = buildMacroPhase(state, example.seat);
      const targets: Record<string, number[]> = {};
      for (const [tile, features] of macro.target) targets[String(tile)] = features;
      out.write(`${JSON.stringify({
        g: gameId,
        t: example.turn,
        s: example.seat,
        value: example.value,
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
