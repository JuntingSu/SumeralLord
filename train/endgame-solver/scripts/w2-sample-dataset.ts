// w2-sample-dataset.ts — 从枚举 run 抽样 prop v=2 局面，生成 W2 特征/标签数据集
//
// 标签：
//   label=1  : W2 true（mode=w2），完整 D 反驳未找到反驳
//   label=2  : W1（当前回合直接杀，单独标记，训练 W2 时排除）
//   label=0  : 负例筛 sound 模式确认的 definitely-not-W2
//   label=-1 : unknown（未标注，不应当负例）
//
// 输出 JSONL，每行包含 node/line/turn/seat/label/mode/features。
import fs from 'node:fs';
import path from 'node:path';
import type { GameState } from '@dl/shared';
import { RunFile } from '../lib/runfile.js';
import { quickNotW2 } from '../lib/w2/negative.js';
import { w2Check } from '../lib/w2/w2.js';
import { extractW2Features } from '../lib/w2/features.js';

interface Args {
  run: string;
  sample: number;
  seed: number;
  out: string;
  maxMs: number;
  turnMin: number;
  turnMax: number;
  noNegative: boolean;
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
  const sample = argValue(argv, '--sample');
  const out = argValue(argv, '--out');
  if (!run || !sample || !out) {
    console.error('用法: w2-sample-dataset.ts --run <dir> --sample <n> --out <file.jsonl> [--seed 1] [--max-ms 50] [--turn-min 5] [--turn-max 12] [--no-negative]');
    process.exit(1);
  }
  return {
    run,
    sample: Number(sample),
    seed: argValue(argv, '--seed') ? Number(argValue(argv, '--seed')) : 1,
    out,
    maxMs: argValue(argv, '--max-ms') ? Number(argValue(argv, '--max-ms')) : 50,
    turnMin: argValue(argv, '--turn-min') ? Number(argValue(argv, '--turn-min')) : 5,
    turnMax: argValue(argv, '--turn-max') ? Number(argValue(argv, '--turn-max')) : 12,
    noNegative: argv.includes('--no-negative'),
  };
}

function makeRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

interface EventScan {
  bits: Uint8Array;
  /** node → 线编号（来自 events.jsonl 的 line 事件 path）；-1 表示未归属 */
  lineOf: Int32Array;
}

function scanEvents(dir: string, nodeN: number): EventScan {
  const bits = new Uint8Array((nodeN + 7) >> 3);
  const lineOf = new Int32Array(nodeN).fill(-1);
  const lineIndex = new Map<string, number>();
  let nextLine = 0;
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
      if (!line.includes('"k":"label"') && !line.includes('"k":"line"')) continue;
      try {
        const e = JSON.parse(line) as {
          k?: string;
          node?: number;
          v?: number;
          src?: number;
          id?: string;
          path?: number[];
        };
        if (e.k === 'label' && e.v === 2 && e.src === 3 && typeof e.node === 'number' && e.node < nodeN) {
          bits[e.node >> 3]! |= 1 << (e.node & 7);
        } else if (e.k === 'line' && Array.isArray(e.path) && typeof e.id === 'string') {
          let li = lineIndex.get(e.id);
          if (li === undefined) {
            li = nextLine++;
            lineIndex.set(e.id, li);
          }
          for (const node of e.path) {
            if (node >= 0 && node < nodeN) lineOf[node] = li;
          }
        }
      } catch {}
    }
    rest = Buffer.from(piece.subarray(last + 1));
  }
  fs.closeSync(fd);
  return { bits, lineOf };
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const run = new RunFile(args.run);
  const nodeN = run.nodeCount;
  const { bits, lineOf } = scanEvents(args.run, nodeN);
  const propNodes: number[] = [];
  for (let i = 0; i < nodeN; i++) if (bits[i >> 3]! & (1 << (i & 7))) propNodes.push(i);
  console.error(`prop v=2 nodes: ${propNodes.length}`);

  const rng = makeRng(args.seed);
  const picked = new Set<number>();
  const outPath = path.resolve(args.out);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  console.error(`output: ${outPath}`);
  // 同步写：主循环是纯同步 CPU 计算，异步 WriteStream 会一直排队不落盘。
  // 用每进程唯一的 .tmp，结束后 rename，避免残留进程/同名句柄竞争。
  const tmpPath = `${outPath}.tmp-${process.pid}`;
  const outFd = fs.openSync(tmpPath, 'w');
  const counts: Record<string, number> = { '1': 0, '2': 0, '0': 0, '-1': 0 };
  const byTurnPos = new Map<number, number>();
  let sampled = 0;
  let attempted = 0;
  const started = Date.now();

  while (sampled < args.sample && attempted < args.sample * 80) {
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

    let label = -1;
    let mode: string | null = null;
    let negReasons: string[] = [];
    let w2ms = 0;
    let refCount = 0;

    if (!args.noNegative) {
      const neg = quickNotW2(state, seat, dSeat, { mode: 'sound' });
      if (neg.notW2) {
        label = 0;
        mode = 'neg';
        negReasons = neg.reasons.map((r) => r.filter);
      }
    }
    if (label !== 0) {
      const t0 = Date.now();
      const w = w2Check(state, seat, { maxMs: args.maxMs });
      w2ms = Date.now() - t0;
      refCount = w.refutations?.length ?? 0;
      if (w.verdict === 'true') {
        if (w.mode === 'w2') {
          label = 1;
          mode = 'w2';
        } else {
          label = 2;
          mode = 'w1';
        }
      } else {
        label = -1;
        mode = 'unknown';
      }
    }

    // 线编号来自 events.jsonl 的 line 事件 path；未归属的用负数保证唯一分组
    const line = lineOf[node]! >= 0 ? lineOf[node]! : -node - 1;
    const features = extractW2Features(state, seat, dSeat);

    fs.writeSync(
      outFd,
      JSON.stringify({
        node,
        line,
        turn,
        seat,
        label,
        mode,
        negReasons,
        refCount,
        w2ms,
        features,
      }) + '\n',
    );
    counts[String(label)] = (counts[String(label)] ?? 0) + 1;
    if (label === 1) byTurnPos.set(turn, (byTurnPos.get(turn) ?? 0) + 1);
    sampled++;
    if (sampled % 500 === 0) {
      fs.fsyncSync(outFd);
      const size = fs.fstatSync(outFd).size;
      const ms = Date.now() - started;
      console.error(
        `[${sampled}/${args.sample}] labels=${JSON.stringify(counts)} size=${size} avg=${(ms / sampled).toFixed(1)}ms`,
      );
    }
  }

  fs.fsyncSync(outFd);
  const finalSize = fs.fstatSync(outFd).size;
  fs.closeSync(outFd);
  fs.renameSync(tmpPath, outPath);
  console.error(`final size: ${finalSize}`);
  const ms = Date.now() - started;
  console.log(
    JSON.stringify({
      run: args.run,
      sampled,
      attempted,
      counts,
      positivesByTurn: Object.fromEntries([...byTurnPos.entries()].sort((a, b) => a[0] - b[0])),
      elapsedMs: ms,
      avgMs: ms / Math.max(sampled, 1),
      out: args.out,
    }),
  );
}

main();
