// w2-policy-eval.ts — W2 叫杀策略执行成功率评估
//
// 输入一组已确认 W2 局面（label=1 的 JSONL 或逗号分隔 node id），
// 用 policy-guided beam 产出完整 A 回合，再由 dRefute 验证。
//
// 用法：
//   tsx w2-policy-eval.ts --run <dir> --nodes <file.jsonl> --model <ranker.json>
//       [--limit 100] [--beam-width 6] [--max-ms 500] [--json]
import fs from 'node:fs';
import path from 'node:path';
import type { GameState } from '@dl/shared';
import { RunFile } from '../lib/runfile.js';
import { planWithPolicy, loadPolicyModel } from '../lib/w2/policy.js';
import { w2Check } from '../lib/w2/w2.js';

interface Args {
  run: string;
  nodes: string;
  model: string;
  limit: number;
  beamWidth: number;
  maxMs: number;
  maxSteps: number;
  expand: number;
  hybrid: boolean;
  searchMs: number;
  json: boolean;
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
  const nodes = argValue(argv, '--nodes');
  const model = argValue(argv, '--model');
  if (!run || !nodes || !model) {
    console.error('用法: w2-policy-eval.ts --run <dir> --nodes <file.jsonl|nodes.csv> --model <ranker.json> [--limit 100]');
    process.exit(1);
  }
  return {
    run,
    nodes,
    model,
    limit: argValue(argv, '--limit') ? Number(argValue(argv, '--limit')) : 1000,
    beamWidth: argValue(argv, '--beam-width') ? Number(argValue(argv, '--beam-width')) : 6,
    maxMs: argValue(argv, '--max-ms') ? Number(argValue(argv, '--max-ms')) : 500,
    maxSteps: argValue(argv, '--max-steps') ? Number(argValue(argv, '--max-steps')) : 10,
    expand: argValue(argv, '--expand') ? Number(argValue(argv, '--expand')) : 3,
    hybrid: argv.includes('--hybrid'),
    searchMs: argValue(argv, '--search-ms') ? Number(argValue(argv, '--search-ms')) : 300,
    json: argv.includes('--json'),
  };
}

function loadNodes(file: string): number[] {
  const text = fs.readFileSync(path.resolve(file), 'utf8');
  const out: number[] = [];
  if (text.trim().startsWith('[')) {
    for (const x of JSON.parse(text) as Array<number | { node: number; label?: number }>) {
      if (typeof x === 'number') out.push(x);
      else if (x.label === undefined || x.label === 1) out.push(x.node);
    }
    return [...new Set(out)];
  }
  if (/^\s*-?\d+(\s*,\s*-?\d+)*\s*$/.test(text)) {
    return [...new Set(text.split(',').map((x) => Number(x.trim())).filter((x) => Number.isFinite(x)))];
  }
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line) as { node: number; label?: number };
      if (r.label === undefined || r.label === 1) out.push(r.node);
    } catch {}
  }
  return [...new Set(out)];
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const model = loadPolicyModel(path.resolve(args.model));
  const run = new RunFile(args.run);
  const nodes = loadNodes(args.nodes).slice(0, args.limit);
  console.error(`nodes: ${nodes.length}`);

  let success = 0;
  let handSuccess = 0;
  let totalMs = 0;
  let totalNodes = 0;
  let hybridSuccess = 0;
  let hybridMs = 0;
  const failures: number[] = [];
  const rows: Array<{ node: number; success: boolean; ms: number; nodes: number; hand: string; hybrid: boolean; source: string }> = [];

  for (const node of nodes) {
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

    const t0 = Date.now();
    const plan = planWithPolicy(state, seat, dSeat, model, {
      beamWidth: args.beamWidth,
      maxMs: args.maxMs,
      maxSteps: args.maxSteps,
      expandPerNode: args.expand,
    });
    const ms = Date.now() - t0;
    totalMs += ms;
    totalNodes += plan.nodes;
    if (plan.success) success++;
    else failures.push(node);

    let handLabel = 'skipped';
    let hybrid = plan.success;
    let hybridTime = ms;
    if (!args.hybrid || !plan.success) {
      const t1 = Date.now();
      const hand = w2Check(state, seat, { maxMs: args.searchMs });
      const handTime = Date.now() - t1;
      handLabel = hand.verdict === 'true' ? (hand.mode === 'w1' ? 'w1' : 'w2') : hand.verdict;
      if (hand.verdict === 'true') handSuccess++;
      if (!plan.success && hand.verdict === 'true') {
        hybrid = true;
        hybridTime += handTime;
      }
    }
    if (hybrid) hybridSuccess++;
    hybridMs += hybridTime;

    rows.push({ node, success: plan.success, ms, nodes: plan.nodes, hand: handLabel, hybrid, source: plan.success ? 'policy' : hybrid ? 'search' : 'none' });
    if (!args.json && rows.length % 20 === 0) {
      console.error(`[${rows.length}/${nodes.length}] policy ${success} hand ${handSuccess}`);
    }
  }

  const n = rows.length;
  const summary = {
    run: args.run,
    model: args.model,
    nodes: n,
    policySuccess: success,
    policyRate: success / Math.max(n, 1),
    handSuccess,
    handRate: handSuccess / Math.max(n, 1),
    hybridSuccess,
    hybridRate: hybridSuccess / Math.max(n, 1),
    avgMs: totalMs / Math.max(n, 1),
    hybridAvgMs: hybridMs / Math.max(n, 1),
    avgNodes: totalNodes / Math.max(n, 1),
    failures: failures.slice(0, 50),
  };
  if (args.json) {
    console.log(JSON.stringify({ summary, rows }, null, 2));
    return;
  }
  console.log(JSON.stringify(summary, null, 2));
}

main();
