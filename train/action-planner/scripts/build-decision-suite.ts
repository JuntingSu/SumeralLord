// build-decision-suite.ts — 固定 action 决策点套件（用于「计划质量」配对评测）。
// 从 v1 自对弈日志里抽取 ACTION 阶段起点，按回合分层抽样，冻结成 JSONL。
// 用法: npx tsx action-planner/scripts/build-decision-suite.ts <logsDir> <games> <perBucket> <out.jsonl>
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { extractActionPhasesFromText } from '../lib/replay.js';
import type { GameState } from '@dl/shared';

const input = process.argv[2];
const games = Number(process.argv[3] ?? 20);
const perBucket = Number(process.argv[4] ?? 100);
const output = process.argv[5];
if (!input || !output) throw new Error('usage: build-decision-suite.ts <logsDir> <games> <perBucket> <out.jsonl>');

const files = readdirSync(input).filter((name) => /^game-.*\.jsonl$/.test(name)).sort().slice(0, games);
interface Pick { game: string; bucket: string; entry: Record<string, unknown> }
const buckets = new Map<string, Pick[]>();
const bucketOf = (turn: number): string => (turn <= 4 ? '1-4' : turn <= 8 ? '5-8' : turn <= 12 ? '9-12' : '13+');

for (const file of files) {
  const examples = extractActionPhasesFromText(readFileSync(path.join(input, file), 'utf8')) ?? [];
  for (const example of examples) {
    if (!example.complete || example.rawIntents.length === 0) continue;
    if (example.startState.phase !== 'ACTION' || example.startState.finished) continue;
    const bucket = bucketOf(example.startState.turn);
    const list = buckets.get(bucket) ?? [];
    list.push({
      game: file,
      bucket,
      entry: {
        gameId: example.gameId,
        mapId: example.mapId,
        phaseIndex: example.phaseIndex,
        seat: example.seat,
        turn: example.startState.turn,
        humanIntents: example.rawIntents.length,
        startState: example.startState as GameState,
      },
    });
    buckets.set(bucket, list);
  }
}

// Round-robin across games inside each bucket, then fill the total from the largest buckets.
const picked: Pick[] = [];
const order = ['1-4', '5-8', '9-12', '13+'];
for (const key of order) {
  const list = buckets.get(key) ?? [];
  const byGame = new Map<string, Pick[]>();
  for (const item of list) {
    const arr = byGame.get(item.game) ?? [];
    arr.push(item);
    byGame.set(item.game, arr);
  }
  const gamesIn = [...byGame.values()];
  let round = 0;
  while (picked.filter((p) => p.bucket === key).length < perBucket) {
    let added = false;
    for (const arr of gamesIn) {
      if (round < arr.length) {
        picked.push(arr[round]!);
        added = true;
        if (picked.filter((p) => p.bucket === key).length >= perBucket) break;
      }
    }
    if (!added) break;
    round++;
  }
}
const byBucket = Object.fromEntries(order.map((key) => [key, picked.filter((p) => p.bucket === key).length]));
mkdirSync(path.dirname(output), { recursive: true });
writeFileSync(output, `${picked.map((p) => JSON.stringify(p.entry)).join('\n')}\n`);
console.log(JSON.stringify({
  files: files.length,
  available: Object.fromEntries(order.map((key) => [key, (buckets.get(key) ?? []).length])),
  picked: picked.length,
  byBucket,
  output,
}));
