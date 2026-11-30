// w2-hard-mine.ts — 用已训练的特征探针给新样本打分，取高分未标注局面回灌 W2 判定器
//
// 用途：Step 4 hard mining。模型只在“W2 vs 负筛确认负例”上训练；这里用它对新的
// prop v=2 样本打分，取 top-K 跑完整/高预算 W2，确认新正例或 hard negative。
//
// 用法：
//   tsx endgame-solver/scripts/w2-hard-mine.ts --run <dir> --model model.json \
//       --sample 20000 --top 500 --max-ms 200 --seed 1 --out mined.jsonl
import fs from 'node:fs';
import path from 'node:path';
import type { GameState } from '@dl/shared';
import { RunFile } from '../lib/runfile.js';
import { extractW2Features } from '../lib/w2/features.js';
import { w2Check } from '../lib/w2/w2.js';
import { w1Check } from '../lib/w1.js';

const NODE_BYTES = 24;

interface Args {
  run: string;
  model: string;
  sample: number;
  top: number;
  maxMs: number;
  seed: number;
  turnMin: number;
  turnMax: number;
  out: string;
}

interface Model {
  keys: string[];
  w: number[];
  b: number;
  mu: number[];
  sd: number[];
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
  const model = argValue(argv, '--model');
  const out = argValue(argv, '--out');
  if (!run || !model || !out) {
    console.error('用法: w2-hard-mine.ts --run <dir> --model <model.json> --out <file.jsonl> [--sample 20000] [--top 500] [--max-ms 200] [--seed 1]');
    process.exit(1);
  }
  return {
    run,
    model,
    sample: argValue(argv, '--sample') ? Number(argValue(argv, '--sample')) : 20_000,
    top: argValue(argv, '--top') ? Number(argValue(argv, '--top')) : 500,
    maxMs: argValue(argv, '--max-ms') ? Number(argValue(argv, '--max-ms')) : 200,
    seed: argValue(argv, '--seed') ? Number(argValue(argv, '--seed')) : 1,
    turnMin: argValue(argv, '--turn-min') ? Number(argValue(argv, '--turn-min')) : 5,
    turnMax: argValue(argv, '--turn-max') ? Number(argValue(argv, '--turn-max')) : 12,
    out,
  };
}

function makeRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function scanPropV2(dir: string, nodeN: number): Uint8Array {
  const bits = new Uint8Array((nodeN + 7) >> 3);
  const fd = fs.openSync(path.join(dir, 'events.jsonl'), 'r');
  const buf = Buffer.allocUnsafe(8 << 20);
  let rest = Buffer.alloc(0);
  for (;;) {
    const n = fs.readSync(fd, buf, 0, buf.length, null);
    if (n === 0) break;
    const piece = rest.length ? Buffer.concat([rest, buf.subarray(0, n)]) : buf.subarray(0, n);
    const last = piece.lastIndexOf(0x0a);
    if (last < 0) {
      rest = Buffer.from(piece);
      continue;
    }
    for (const line of piece.subarray(0, last).toString('utf8').split('\n')) {
      if (!line.includes('"k":"label"')) continue;
      try {
        const e = JSON.parse(line) as { k?: string; node?: number; v?: number; src?: number };
        if (e.k === 'label' && e.v === 2 && e.src === 3 && typeof e.node === 'number' && e.node < nodeN) {
          bits[e.node >> 3]! |= 1 << (e.node & 7);
        }
      } catch {}
    }
    rest = Buffer.from(piece.subarray(last + 1));
  }
  fs.closeSync(fd);
  return bits;
}

function scoreFeatures(model: Model, feats: Record<string, number>): number {
  let z = model.b;
  for (let i = 0; i < model.keys.length; i++) {
    let x = feats[model.keys[i]!] ?? 0;
    const sd = model.sd[i] || 1;
    x = (x - model.mu[i]!) / sd;
    z += model.w[i]! * x;
  }
  return 1 / (1 + Math.exp(-Math.max(-40, Math.min(40, z))));
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const raw = JSON.parse(fs.readFileSync(path.resolve(args.model), 'utf8')) as Model | { model: Model };
  const model: Model = (raw as { model?: Model }).model ?? (raw as Model);
  const run = new RunFile(args.run);
  const nodeN = run.nodeCount;
  const bits = scanPropV2(args.run, nodeN);
  const propNodes: number[] = [];
  for (let i = 0; i < nodeN; i++) if (bits[i >> 3]! & (1 << (i & 7))) propNodes.push(i);
  console.error(`prop v=2 nodes: ${propNodes.length}`);

  const rng = makeRng(args.seed);
  const picked = new Set<number>();
  const scored: Array<{ node: number; score: number }> = [];
  let attempted = 0;
  let skippedW1 = 0;
  while (scored.length < args.sample && attempted < args.sample * 60) {
    attempted++;
    const node = propNodes[Math.floor(rng() * propNodes.length)]!;
    if (picked.has(node)) continue;
    picked.add(node);
    const turn = run.turnOf(node);
    if (turn < args.turnMin || turn > args.turnMax) continue;
    let state: GameState;
    try {
      state = run.stateOf(node);
    } catch {
      continue;
    }
    if (state.finished || state.phase !== 'ACTION') continue;
    const seat = state.currentSeat;
    const dSeat = state.forces.find((f) => f.exists && f.alive && f.seat !== seat)?.seat;
    if (dSeat === undefined) continue;
    // W1 位置会被模型排到最前，但那是“当前回合直接杀”，不是 W2；硬挖掘时剔除。
    if (w1Check(state, seat).w1) {
      skippedW1++;
      continue;
    }
    const feats = extractW2Features(state, seat, dSeat);
    scored.push({ node, score: scoreFeatures(model, feats) });
  }
  scored.sort((a, b) => b.score - a.score);
  const top = scored.slice(0, args.top);
  console.error(`scored ${scored.length} (skipped W1 ${skippedW1}), top score ${top[0]?.score.toFixed(4)}`);

  const outPath = path.resolve(args.out);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const fd = fs.openSync(outPath, 'w');
  const counts: Record<string, number> = { '1': 0, '2': 0, '0': 0, '-1': 0 };
  for (const item of top) {
    const state = run.stateOf(item.node);
    const seat = state.currentSeat;
    const r = w2Check(state, seat, { maxMs: args.maxMs });
    const label = r.verdict === 'true' ? (r.mode === 'w2' ? 1 : 2) : -1;
    counts[String(label)] = (counts[String(label)] ?? 0) + 1;
    fs.writeSync(
      fd,
      JSON.stringify({
        node: item.node,
        score: item.score,
        label,
        mode: r.mode ?? r.verdict,
        refCount: r.refutations?.length ?? 0,
        ms: r.stats.elapsedMs,
      }) + '\n',
    );
  }
  fs.fsyncSync(fd);
  fs.closeSync(fd);
  console.log(JSON.stringify({ run: args.run, sample: scored.length, skippedW1, top: top.length, counts, out: outPath }));
}

main();
