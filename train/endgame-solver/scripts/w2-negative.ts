// w2-negative.ts — W2 快速负例筛 CLI
//
// 用法：
//   tsx endgame-solver/scripts/w2-negative.ts --state pos.json [--mode sound|aggressive]
//   tsx endgame-solver/scripts/w2-negative.ts --run <runDir> --node 123
//   tsx endgame-solver/scripts/w2-negative.ts --run <runDir> --sample 300 [--compare] [--mode sound]
//
// --compare：对每个抽样局面同时跑完整 w2Check，统计 sound 模式下是否误杀真正例。
import fs from 'node:fs';
import path from 'node:path';
import type { GameState } from '@dl/shared';
import { RunFile } from '../lib/runfile.js';
import { quickNotW2 } from '../lib/w2/negative.js';
import type { NegativeResult } from '../lib/w2/negative.js';
import { w2Check } from '../lib/w2/w2.js';

interface Args {
  state: string | null;
  run: string | null;
  nodes: number[];
  sample: number | null;
  seed: number;
  turnMin: number | null;
  turnMax: number | null;
  attacker: number | 'current';
  mode: 'sound' | 'aggressive';
  compare: boolean;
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
  const modeRaw = (argValue(argv, '--mode') ?? 'sound').toLowerCase();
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
    mode: modeRaw === 'aggressive' ? 'aggressive' : 'sound',
    compare: argv.includes('--compare'),
    json: argv.includes('--json'),
    verbose: argv.includes('--verbose'),
  };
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

function printResult(r: NegativeResult, ctx: string): void {
  console.log(`NOT_W2 = ${r.notW2}  mode=${r.mode}  ${ctx}`);
  console.log(
    `攻方 ${r.attackerSeat}｜守方 ${r.defenderSeat}｜${r.stats.elapsedMs}ms｜` +
      `D据点 ${r.stats.dStrongholds}（存活 ${r.stats.survivingD}）｜空城 ${r.stats.emptyCities}｜A可达 ${r.stats.aReachTiles}｜D planter ${r.stats.dPlanters}`,
  );
  for (const reason of r.reasons) console.log(`  [${reason.filter}] ${reason.detail}`);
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
  if (!args.state && !args.run) {
    console.error('用法: w2-negative.ts --state pos.json | --run <dir> --node <ids> | --run <dir> --sample <n>');
    process.exit(1);
  }

  if (args.state) {
    const { state, attackerSeat } = loadStateFile(args.state);
    const seat = args.attacker === 'current' ? (attackerSeat ?? state.currentSeat) : args.attacker;
    const r = quickNotW2(state, seat, undefined, { mode: args.mode });
    if (args.json) console.log(JSON.stringify({ source: args.state, result: r }, null, 2));
    else printResult(r, `｜turn ${state.turn} phase ${state.phase}`);
    return;
  }

  const run = new RunFile(args.run!);

  if (args.nodes.length > 0) {
    for (const node of args.nodes) {
      const state = run.stateOf(node);
      const seat = args.attacker === 'current' ? state.currentSeat : args.attacker;
      const r = quickNotW2(state, seat, undefined, { mode: args.mode });
      if (args.json) console.log(JSON.stringify({ node, result: r }));
      else printResult(r, `｜node ${node} turn ${state.turn} phase ${state.phase}`);
    }
    return;
  }

  const n = args.sample!;
  const rng = makeRng(args.seed);
  const picked = new Set<number>();
  const rows: Array<{
    node: number;
    turn: number;
    seat: number;
    notW2: boolean;
    reasons: string[];
    ms: number;
    w2?: string;
    falseNegative?: boolean;
  }> = [];
  const byFilter = new Map<string, number>();
  let attempts = 0;
  const maxAttempts = Math.max(n * 60, 1000);
  let skipped = 0;
  let quickMs = 0;
  let w2Ms = 0;

  while (rows.length < n && attempts < maxAttempts) {
    attempts++;
    const node = Math.floor(rng() * run.nodeCount);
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

    const t0 = Date.now();
    const r = quickNotW2(state, seat, undefined, { mode: args.mode });
    const ms = Date.now() - t0;
    quickMs += ms;
    for (const reason of r.reasons) byFilter.set(reason.filter, (byFilter.get(reason.filter) ?? 0) + 1);

    let w2: string | undefined;
    let falseNegative: boolean | undefined;
    if (args.compare) {
      const t1 = Date.now();
      const full = w2Check(state, seat);
      w2Ms += Date.now() - t1;
      w2 = full.mode === 'w1' ? 'w1' : full.mode === 'w2' ? 'w2' : full.verdict;
      falseNegative = r.notW2 && full.verdict === 'true';
    }

    rows.push({ node, turn, seat, notW2: r.notW2, reasons: r.reasons.map((x) => x.filter), ms, w2, falseNegative });
  }

  const excluded = rows.filter((r) => r.notW2);
  const pct = (x: number) => ((x / Math.max(rows.length, 1)) * 100).toFixed(1) + '%';
  if (args.json) {
    console.log(
      JSON.stringify(
        {
          run: args.run,
          mode: args.mode,
          sampled: rows.length,
          excluded: excluded.length,
          byFilter: Object.fromEntries(byFilter),
          avgQuickMs: quickMs / Math.max(rows.length, 1),
          avgW2Ms: args.compare ? w2Ms / Math.max(rows.length, 1) : null,
          falseNegatives: rows.filter((r) => r.falseNegative).map((r) => r.node),
          rows,
        },
        null,
        2,
      ),
    );
    return;
  }

  console.log(`run ${args.run}｜mode ${args.mode}｜抽样 ${rows.length}（尝试 ${attempts}，跳过 ${skipped}）`);
  console.log(`排除: ${excluded.length} (${pct(excluded.length)})｜平均 ${(quickMs / Math.max(rows.length, 1)).toFixed(2)}ms/局面`);
  console.log(
    `按筛子: ${[...byFilter.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => `${k}=${v}`)
      .join(' ')}`,
  );
  if (args.compare) {
    const fn = rows.filter((r) => r.falseNegative);
    const w2rows = rows.filter((r) => r.w2 === 'w2');
    const w1rows = rows.filter((r) => r.w2 === 'w1');
    console.log(
      `对照 w2Check: W1=${w1rows.length} W2=${w2rows.length}｜误杀 ${fn.length}｜avg w2 ${(w2Ms / Math.max(rows.length, 1)).toFixed(1)}ms`,
    );
    if (args.verbose) {
      for (const r of fn.slice(0, 20)) console.log(`  !! false negative node ${r.node} turn ${r.turn}`);
      for (const r of w2rows.slice(0, 20)) console.log(`  W2 node ${r.node} turn ${r.turn} excluded=${r.notW2}`);
    }
  }
}

main();
