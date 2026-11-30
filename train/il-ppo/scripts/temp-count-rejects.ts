// temp-count-rejects.ts — 只读：人类示范里有多少意图被权威 reducer 拒绝（= 日志是否只含成功意图）
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyIntent, initState } from '@dl/shared';
import type { GameState } from '@dl/shared';
import { parseLogText } from '../env/env.js';

const TRAIN_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const logsDir = path.join(TRAIN_ROOT, 'v1', 'runs', 'logs');
const N = Number(process.argv[2] ?? '15');
const FROM = Number(process.argv[3] ?? '4461');

const files = readdirSync(logsDir)
  .filter((f) => /^game-(\d+)\.jsonl$/.test(f))
  .map((f) => ({ f, n: parseInt(f.match(/^game-(\d+)/)![1], 10) }))
  .filter((x) => x.n >= FROM)
  .sort((a, b) => a.n - b.n)
  .slice(0, N);

let tot = 0;
let rej = 0;
const byType = new Map<string, number>();
for (const { f } of files) {
  const parsed = parseLogText(readFileSync(path.join(logsDir, f), 'utf8'));
  if (!parsed) continue;
  let state: GameState = initState({
    map: parsed.start.map,
    seatAssignments: parsed.start.seatAssignments,
    timeSettings: parsed.start.timeSettings,
    seed: parsed.start.seed,
  }).state;
  for (const it of parsed.intents) {
    tot++;
    const r = applyIntent(state, { actor: { kind: 'PLAYER', seat: it.fromSeat }, intent: it.intent });
    if (r.ok) {
      state = r.state;
    } else {
      rej++;
      byType.set(it.intent.intentType, (byType.get(it.intent.intentType) ?? 0) + 1);
    }
  }
}
console.log(`[rejects] 局数=${files.length} 意图总数=${tot} 被拒=${rej} (${((rej / Math.max(1, tot)) * 100).toFixed(2)}%)`);
console.log(`[rejects] 按类型: ${[...byType.entries()].map(([k, v]) => `${k}:${v}`).join(' ')}`);
