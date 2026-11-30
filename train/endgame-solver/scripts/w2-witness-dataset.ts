// w2-witness-dataset.ts — 为已确认 W2 正例提取多条 witness（A 的完整叫杀回合）
//
// 输入：w2-sample-dataset.ts 生成的 JSONL（label=1 的行）
// 输出：每行一个局面 + 多条 witness：{ intents, points, postA }
//
// witness 来源：不同预算/宽度的 W2 beam + 构造式候选；去重后最多 N 条。
import fs from 'node:fs';
import path from 'node:path';
import type { GameState, PlayerIntent } from '@dl/shared';
import { applyIntent } from '@dl/shared';
import { RunFile } from '../lib/runfile.js';
import { w2Check } from '../lib/w2/w2.js';
import { applyPoints, ensureAddPoint, finishTurn } from '../lib/w2/turn-ops.js';
import { summarizeStrongholds } from '../lib/w2/util.js';

interface Args {
  run: string;
  dataset: string;
  out: string;
  maxPositions: number;
  witnesses: number;
  maxMs: number;
}

function argValue(argv: string[], name: string): string | null {
  const i = argv.indexOf(name);
  if (i >= 0 && i + 1 < argv.length) return argv[i + 1]!;
  const pref = name + '=';
  const hit = argv.find((a) => a.startsWith(pref));
  return hit ? hit.slice(pref.length) : null;
}

function parseArgs(argv: string[]): Args {
  const run = argValue(argv, '--run');
  const dataset = argValue(argv, '--dataset');
  const out = argValue(argv, '--out');
  if (!run || !dataset || !out) {
    console.error(
      '用法: w2-witness-dataset.ts --run <dir> --dataset <w2-dataset.jsonl> --out <witness.jsonl> [--max-positions 10000] [--witnesses 4] [--max-ms 300]',
    );
    process.exit(1);
  }
  return {
    run,
    dataset,
    out,
    maxPositions: argValue(argv, '--max-positions') ? Number(argValue(argv, '--max-positions')) : 10_000,
    witnesses: argValue(argv, '--witnesses') ? Number(argValue(argv, '--witnesses')) : 4,
    maxMs: argValue(argv, '--max-ms') ? Number(argValue(argv, '--max-ms')) : 300,
  };
}

function replayWitness(state: GameState, seat: number, intents: PlayerIntent[], points: Array<{ tile: number; amount: number }>): GameState | null {
  let cur = state;
  for (const it of intents) {
    if (cur.currentSeat !== seat || cur.phase !== 'ACTION') return null;
    const r = applyIntent(cur, { actor: { kind: 'PLAYER', seat }, intent: it });
    if (!r.ok) return null;
    cur = r.state;
  }
  const add = ensureAddPoint(cur, seat);
  if (!add) return null;
  cur = add;
  const after = applyPoints(cur, seat, points);
  if (!after) return null;
  cur = after;
  if (cur.currentSeat === seat) {
    const ended = finishTurn(cur, seat);
    if (!ended) return null;
    cur = ended;
  }
  return cur;
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const run = new RunFile(args.run);
  const rows = fs
    .readFileSync(path.resolve(args.dataset), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { node: number; turn: number; seat: number; label: number; line?: number });
  const positives = rows.filter((r) => r.label === 1).slice(0, args.maxPositions);
  console.error(`W2 positives: ${positives.length}`);

  const configs = [
    { label: 'constructive', maxMs: args.maxMs, beam: false as const },
    { label: 'beam24', maxMs: args.maxMs, beam: { width: 24, depth: 8, evalPerDepth: 4 } },
    { label: 'beam40', maxMs: args.maxMs, beam: { width: 40, depth: 8, evalPerDepth: 8 } },
    { label: 'beam56', maxMs: args.maxMs, beam: { width: 56, depth: 10, evalPerDepth: 12 } },
  ];

  const outPath = path.resolve(args.out);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const fd = fs.openSync(outPath, 'w');
  let written = 0;
  let totalWitnesses = 0;
  const started = Date.now();

  for (const row of positives) {
    let state: GameState;
    try {
      state = run.stateOf(row.node);
    } catch {
      continue;
    }
    if (state.finished || state.phase !== 'ACTION') continue;
    const seat = state.currentSeat;

    const seen = new Set<string>();
    const witnesses: Array<{ intents: PlayerIntent[]; points: Array<{ tile: number; amount: number }>; postA: unknown }> = [];

    for (const cfg of configs) {
      if (witnesses.length >= args.witnesses) break;
      const r = w2Check(state, seat, { maxMs: cfg.maxMs, beam: cfg.beam });
      if (!r.witness || r.mode !== 'w2') continue;
      const key = JSON.stringify({ i: r.witness.intents, p: r.witness.points });
      if (seen.has(key)) continue;
      const postA = replayWitness(state, seat, r.witness.intents, r.witness.points);
      if (!postA) continue;
      seen.add(key);
      witnesses.push({
        intents: r.witness.intents,
        points: r.witness.points,
        postA: {
          turn: postA.turn,
          currentSeat: postA.currentSeat,
          phase: postA.phase,
          finished: postA.finished,
          dStrongholds: summarizeStrongholds(postA, postA.forces.find((f) => f.exists && f.alive && f.seat !== seat)?.seat ?? -1),
        },
      });
    }

    if (witnesses.length === 0) continue;
    fs.writeSync(
      fd,
      JSON.stringify({
        node: row.node,
        line: row.line ?? -row.node - 1,
        turn: row.turn,
        seat,
        witnesses,
      }) + '\n',
    );
    written++;
    totalWitnesses += witnesses.length;
    if (written % 50 === 0) {
      const ms = Date.now() - started;
      console.error(`[${written}/${positives.length}] witnesses=${totalWitnesses} avg=${(ms / written).toFixed(1)}ms`);
    }
  }

  fs.fsyncSync(fd);
  fs.closeSync(fd);
  console.log(
    JSON.stringify({
      run: args.run,
      positions: written,
      witnesses: totalWitnesses,
      avgWitnesses: totalWitnesses / Math.max(written, 1),
      elapsedMs: Date.now() - started,
      out: outPath,
    }),
  );
}

main();
