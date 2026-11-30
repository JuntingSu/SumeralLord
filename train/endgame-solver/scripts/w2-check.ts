// w2-check.ts — W2 判定 CLI（Phase 1：可靠正例 / unknown）
//
// 用法：
//   tsx endgame-solver/scripts/w2-check.ts --state pos.json [--attacker 1] [--json]
//   tsx endgame-solver/scripts/w2-check.ts --run <runDir> --node 123,456
//   tsx endgame-solver/scripts/w2-check.ts --run <runDir> --sample 100 [--seed 1] [--turn-min 5] [--turn-max 12]
import fs from 'node:fs';
import path from 'node:path';
import type { GameState, PlayerIntent } from '@dl/shared';
import { RunFile } from '../lib/runfile.js';
import { w2Check } from '../lib/w2/w2.js';
import type { W2Result } from '../lib/w2/types.js';

interface Args {
  state: string | null;
  run: string | null;
  nodes: number[];
  sample: number | null;
  seed: number;
  turnMin: number | null;
  turnMax: number | null;
  attacker: number | 'current';
  maxCandidates: number;
  maxMs: number;
  beam: boolean;
  beamWidth: number;
  beamDepth: number;
  beamEval: number;
  json: boolean;
  verbose: boolean;
}

function argValue(argv: string[], name: string): string | null {
  const i = argv.indexOf(name);
  if (i >= 0 && i + 1 < argv.length) return argv[i + 1]!;
  const pref = name + '=';
  const hit = argv.find((a) => a.startsWith(pref));
  return hit ? hit.slice(pref.length) : null;
}

function parseArgs(argv: string[]): Args {
  const nodeRaw = argValue(argv, '--node');
  const attackerRaw = argValue(argv, '--attacker');
  const seedRaw = argValue(argv, '--seed');
  const turnMinRaw = argValue(argv, '--turn-min');
  const turnMaxRaw = argValue(argv, '--turn-max');
  const sampleRaw = argValue(argv, '--sample');
  const maxCandRaw = argValue(argv, '--max-candidates');
  return {
    state: argValue(argv, '--state'),
    run: argValue(argv, '--run'),
    nodes: nodeRaw
      ? nodeRaw
          .split(',')
          .map((x) => x.trim())
          .filter(Boolean)
          .map(Number)
      : [],
    sample: sampleRaw ? Number(sampleRaw) : null,
    seed: seedRaw ? Number(seedRaw) : 1,
    turnMin: turnMinRaw ? Number(turnMinRaw) : null,
    turnMax: turnMaxRaw ? Number(turnMaxRaw) : null,
    attacker: attackerRaw && attackerRaw !== 'current' ? Number(attackerRaw) : 'current',
    maxCandidates: maxCandRaw ? Number(maxCandRaw) : 24,
    maxMs: argValue(argv, '--max-ms') ? Number(argValue(argv, '--max-ms')) : 50,
    beam: !argv.includes('--no-beam'),
    beamWidth: argValue(argv, '--beam-width') ? Number(argValue(argv, '--beam-width')) : 24,
    beamDepth: argValue(argv, '--beam-depth') ? Number(argValue(argv, '--beam-depth')) : 7,
    beamEval: argValue(argv, '--beam-eval') ? Number(argValue(argv, '--beam-eval')) : 4,
    json: argv.includes('--json'),
    verbose: argv.includes('--verbose'),
  };
}

function printUsage(): never {
  console.error(
    [
      '用法：',
      '  tsx endgame-solver/scripts/w2-check.ts --state <pos.json> [--attacker <seat>] [--json]',
      '  tsx endgame-solver/scripts/w2-check.ts --run <runDir> --node <id[,id...]> [--attacker <seat>]',
      '  tsx endgame-solver/scripts/w2-check.ts --run <runDir> --sample <n> [--seed 1] [--turn-min 5] [--turn-max 12]',
      '',
      '选项：',
      '  --attacker current|seat  攻方座位（默认 current）',
      '  --max-candidates <n>     A 构造候选上限（默认 16）',
      '  --max-ms <n>             单次判定总预算（默认 50ms）',
      '  --no-beam                关闭 beam fallback',
      '  --beam-width <n>         beam 宽度（默认 24）',
      '  --beam-depth <n>         beam 最大动作深度（默认 7）',
      '  --beam-eval <n>          每层评估 top N 个“立即结束”（默认 4）',
      '  --json                   机器可读输出',
    ].join('\n'),
  );
  process.exit(1);
}

function loadStateFile(file: string): { state: GameState; attackerSeat?: number } {
  const raw = JSON.parse(fs.readFileSync(path.resolve(file), 'utf8')) as
    | GameState
    | { state: GameState; attackerSeat?: number };
  if (raw && typeof raw === 'object' && 'tiles' in raw && Array.isArray((raw as GameState).tiles)) {
    return { state: raw as GameState };
  }
  if (raw && typeof raw === 'object' && 'state' in raw) {
    return raw as { state: GameState; attackerSeat?: number };
  }
  throw new Error('无法识别的局面 JSON：需要 GameState 或 { state, attackerSeat }');
}

function fmtIntent(i: PlayerIntent, columns: number): string {
  switch (i.intentType) {
    case 'MOVE':
      return `M${i.from}>${i.to}`;
    case 'ATTACK':
      return `A${i.from}>${i.to}`;
    case 'ADD_POINT':
      return `P${i.coordinate}+${i.amount}`;
    case 'SWITCH_PHASE':
      return 'SWITCH';
    case 'SURRENDER':
      return 'SURRENDER';
  }
}

function printResult(r: W2Result, ctx: string, columns: number, verbose: boolean): void {
  console.log(`W2 = ${r.verdict}${r.mode ? ` (${r.mode})` : ''}  ${ctx}`);
  console.log(
    `攻方 seat ${r.attackerSeat}｜守方 seat ${r.defenderSeat ?? '-'}｜${r.stats.elapsedMs}ms` +
      `｜beam ${r.stats.beamNodes} 节点 / ${r.stats.beamCandidates} 候选 / ${r.stats.beamMs}ms${r.stats.beamTimedOut ? ' / 超时' : ''}`,
  );
  if (r.reason) console.log(`原因：${r.reason}`);
  if (r.witness) {
    const line = r.witness.intents.map((i) => fmtIntent(i, columns)).join(' ');
    console.log(`A 回合：${line || '（无 ACTION 动作）'}`);
    if (r.witness.points.length) {
      console.log(`A 加点：${r.witness.points.map((p) => `${p.tile}+${p.amount}`).join(' ')}`);
    }
  }
  if (r.refutations && r.refutations.length) {
    console.log(`D 反驳 ${r.refutations.length} 条：`);
    for (const ref of r.refutations.slice(0, verbose ? 20 : 3)) {
      console.log(`  [${ref.kind}] ${ref.detail}`);
    }
  }
}

function makeRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  if (!args.state && !args.run) printUsage();
  if (args.run && args.nodes.length === 0 && args.sample === null) printUsage();

  if (args.state) {
    const { state, attackerSeat } = loadStateFile(args.state);
    const seat = args.attacker === 'current' ? (attackerSeat ?? state.currentSeat) : args.attacker;
    const r = w2Check(state, seat, {
      a: { maxCandidates: args.maxCandidates },
      maxMs: args.maxMs,
      beam: args.beam
        ? { width: args.beamWidth, depth: args.beamDepth, evalPerDepth: args.beamEval }
        : false,
    });
    if (args.json) {
      console.log(JSON.stringify({ source: args.state, seat, turn: state.turn, phase: state.phase, result: r }, null, 2));
      return;
    }
    printResult(r, `｜turn ${state.turn} phase ${state.phase}`, state.columns, args.verbose);
    return;
  }

  const run = new RunFile(args.run!);

  if (args.nodes.length > 0) {
    const rows: Array<{ node: number; result: W2Result }> = [];
    for (const node of args.nodes) {
      const state = run.stateOf(node);
      const seat = args.attacker === 'current' ? state.currentSeat : args.attacker;
      const r = w2Check(state, seat, {
        a: { maxCandidates: args.maxCandidates },
        maxMs: args.maxMs,
        beam: args.beam
          ? { width: args.beamWidth, depth: args.beamDepth, evalPerDepth: args.beamEval }
          : false,
      });
      rows.push({ node, result: r });
      if (!args.json) {
        printResult(r, `｜node ${node} turn ${state.turn} phase ${state.phase}`, state.columns, args.verbose);
        console.log('');
      }
    }
    if (args.json) console.log(JSON.stringify({ run: args.run, nodes: rows }, null, 2));
    return;
  }

  const n = args.sample!;
  const rng = makeRng(args.seed);
  const picked = new Set<number>();
  const rows: Array<{ node: number; turn: number; seat: number; verdict: string; mode?: string; reason?: string; ms: number }> = [];
  const total = run.nodeCount;
  let attempts = 0;
  const maxAttempts = Math.max(n * 60, 1000);
  let skipped = 0;

  while (rows.length < n && attempts < maxAttempts) {
    attempts++;
    const node = Math.floor(rng() * total);
    if (picked.has(node)) continue;
    picked.add(node);
    const turn = run.turnOf(node);
    if (turn === 0xffff) continue;
    if (args.turnMin !== null && turn < args.turnMin) continue;
    if (args.turnMax !== null && turn > args.turnMax) continue;
    let state: GameState;
    try {
      state = run.stateOf(node);
    } catch {
      skipped++;
      continue;
    }
    if (state.finished || state.phase !== 'ACTION') continue;
    if (args.attacker !== 'current' && state.currentSeat !== args.attacker) continue;

    const seat = args.attacker === 'current' ? state.currentSeat : args.attacker;
    const r = w2Check(state, seat, {
      a: { maxCandidates: args.maxCandidates },
      maxMs: args.maxMs,
      beam: args.beam
        ? { width: args.beamWidth, depth: args.beamDepth, evalPerDepth: args.beamEval }
        : false,
    });
    rows.push({ node, turn, seat, verdict: r.verdict, mode: r.mode, reason: r.reason, ms: r.stats.elapsedMs });
  }

  const w1s = rows.filter((r) => r.mode === 'w1');
  const w2s = rows.filter((r) => r.mode === 'w2');
  const unknown = rows.filter((r) => r.verdict === 'unknown');
  const pct = (x: number) => ((x / Math.max(rows.length, 1)) * 100).toFixed(1) + '%';
  if (args.json) {
    console.log(
      JSON.stringify(
        {
          run: args.run,
          sampled: rows.length,
          attempts,
          skipped,
          w1: w1s.length,
          w2: w2s.length,
          unknown: unknown.length,
          rows,
        },
        null,
        2,
      ),
    );
    return;
  }
  console.log(`run ${args.run}｜抽样 ${rows.length}（尝试 ${attempts}，跳过 ${skipped}）`);
  console.log(`W1 直接杀: ${w1s.length} (${pct(w1s.length)})｜W2 true: ${w2s.length} (${pct(w2s.length)})｜unknown: ${unknown.length} (${pct(unknown.length)})`);
  const avgMs = rows.reduce((a, r) => a + r.ms, 0) / Math.max(rows.length, 1);
  const sorted = rows.map((r) => r.ms).sort((a, b) => a - b);
  const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0;
  console.log(`平均耗时 ${avgMs.toFixed(1)}ms/局面｜P95 ${p95}ms｜最大 ${sorted[sorted.length - 1] ?? 0}ms`);
  for (const r of w2s.slice(0, 40)) console.log(`  W2 node ${r.node} turn ${r.turn} seat ${r.seat}`);
  for (const r of w1s.slice(0, 10)) console.log(`  W1 node ${r.node} turn ${r.turn} seat ${r.seat}`);
}

main();
