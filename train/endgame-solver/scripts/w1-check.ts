// w1-check.ts — W1（当前回合直接终结）判定 CLI
//
// 用法：
//   tsx endgame-solver/scripts/w1-check.ts --state pos.json [--attacker 1] [--exact] [--json]
//   tsx endgame-solver/scripts/w1-check.ts --run <runDir> --node 123,456 [--attacker 2] [--exact]
//   tsx endgame-solver/scripts/w1-check.ts --run <runDir> --sample 200 [--seed 1] [--turn-min 5] [--turn-max 12] [--exact]
//
// --state 接受两种 JSON：
//   1) 完整 GameState
//   2) { "state": GameState, "attackerSeat"?: number }
//
// 输出默认是人读摘要；--json 输出机器可读 JSON（单局面为对象，抽样为汇总对象）。
import fs from 'node:fs';
import path from 'node:path';
import type { GameState } from '@dl/shared';
import { RunFile } from '../lib/runfile.js';
import { w1Check, w1Exact } from '../lib/w1.js';
import type { W1ExactResult, W1Result } from '../lib/w1.js';

interface Args {
  state: string | null;
  run: string | null;
  nodes: number[];
  sample: number | null;
  seed: number;
  turnMin: number | null;
  turnMax: number | null;
  attacker: number | 'current';
  exact: boolean;
  turnStart: boolean;
  maxNodes: number;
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
  const nodeRaw = argValue(argv, '--node');
  const attackerRaw = argValue(argv, '--attacker');
  const seedRaw = argValue(argv, '--seed');
  const turnMinRaw = argValue(argv, '--turn-min');
  const turnMaxRaw = argValue(argv, '--turn-max');
  const maxNodesRaw = argValue(argv, '--max-nodes');
  const sampleRaw = argValue(argv, '--sample');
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
    exact: argv.includes('--exact'),
    turnStart: argv.includes('--turn-start'),
    maxNodes: maxNodesRaw ? Number(maxNodesRaw) : 50_000,
    json: argv.includes('--json'),
  };
}

function printUsage(): never {
  console.error(
    [
      '用法：',
      '  tsx endgame-solver/scripts/w1-check.ts --state <pos.json> [--attacker <seat>] [--exact] [--json]',
      '  tsx endgame-solver/scripts/w1-check.ts --run <runDir> --node <id[,id...]> [--attacker <seat>] [--exact]',
      '  tsx endgame-solver/scripts/w1-check.ts --run <runDir> --sample <n> [--seed 1] [--turn-min 5] [--turn-max 12] [--exact]',
      '',
      '选项：',
      '  --attacker current|seat  攻方座位（默认 current = 局面的 currentSeat）',
      '  --turn-start             把局面视作回合开始，忽略 hasMovement 重新发放移动力',
      '  --exact                  额外用真实 reducer 搜索交叉校验',
      '  --max-nodes <n>          exact 搜索的局面上限（默认 50000）',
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

function fmtAttack(a: { tile: number; strength: number; isLinked: boolean; power: number }): string {
  return `${a.tile}(${a.isLinked ? '连' : '断'}${a.strength}→${a.power})`;
}

function describeTargets(r: W1Result): string[] {
  const lines: string[] = [];
  for (const t of r.targets) {
    const cands = t.candidates.map(fmtAttack).join(' + ') || '无';
    const plan = r.plans.find((p) => p.tile === t.tile);
    const planText = plan
      ? `｜计划 ${plan.attacks.map(fmtAttack).join(' + ')} = ${plan.totalPower}`
      : '';
    lines.push(`  据点 ${t.tile}（seat ${t.seat}，守军 ${t.strength}）：贴脸 ${t.adjacentPower} [${cands}]${planText}`);
  }
  return lines;
}

function printSingle(r: W1Result, exact: W1ExactResult | null, ctx: string): void {
  console.log(`W1 = ${r.w1}  ${ctx}`);
  console.log(`攻方 seat ${r.attackerSeat}（team ${r.attackerTeam}）｜敌方 seats [${r.enemySeats.join(', ')}]`);
  if (r.reason !== 'ok') console.log(`原因：${r.reason}`);
  for (const line of describeTargets(r)) console.log(line);
  if (exact) {
    console.log(
      `exact = ${exact.w1}（搜索 ${exact.nodes} 局面${exact.budgetExceeded ? '，超预算' : ''}）` +
        (exact.line.length ? `｜线：${exact.line.map((i) => (i.intentType === 'ATTACK' ? `A${i.from}>${i.to}` : i.intentType)).join(' ')}` : ''),
    );
    if (exact.w1 !== r.w1) console.log('!! static 与 exact 不一致');
  }
}

interface SampleRow {
  node: number;
  turn: number;
  seat: number;
  staticW1: boolean;
  exactW1: boolean | null;
  exactNodes: number;
  budgetExceeded: boolean;
  mismatch: boolean;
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

  const opts = { turnStart: args.turnStart };

  // ---------- 单文件局面 ----------
  if (args.state) {
    const { state, attackerSeat } = loadStateFile(args.state);
    const seat = args.attacker === 'current' ? (attackerSeat ?? state.currentSeat) : args.attacker;
    const r = w1Check(state, seat, opts);
    const exact = args.exact ? w1Exact(state, seat, { ...opts, maxNodes: args.maxNodes }) : null;
    if (args.json) {
      console.log(JSON.stringify({ source: args.state, seat, turn: state.turn, phase: state.phase, static: r, exact }, null, 2));
      return;
    }
    printSingle(r, exact, `｜turn ${state.turn} phase ${state.phase}`);
    return;
  }

  const run = new RunFile(args.run!);

  // ---------- 指定节点 ----------
  if (args.nodes.length > 0) {
    const rows: Array<{ node: number; result: W1Result; exact: W1ExactResult | null }> = [];
    for (const node of args.nodes) {
      const state = run.stateOf(node);
      const seat = args.attacker === 'current' ? state.currentSeat : args.attacker;
      const r = w1Check(state, seat, opts);
      const exact = args.exact ? w1Exact(state, seat, { ...opts, maxNodes: args.maxNodes }) : null;
      rows.push({ node, result: r, exact });
      if (!args.json) {
        printSingle(r, exact, `｜node ${node} turn ${state.turn} phase ${state.phase}`);
        console.log('');
      }
    }
    if (args.json) console.log(JSON.stringify({ run: args.run, nodes: rows }, null, 2));
    return;
  }

  // ---------- 抽样 ----------
  const n = args.sample!;
  const rng = makeRng(args.seed);
  const picked = new Set<number>();
  const rows: SampleRow[] = [];
  const total = run.nodeCount;
  let attempts = 0;
  const maxAttempts = Math.max(n * 100, 1000);
  let staticW1 = 0;
  let exactW1 = 0;
  let mismatches = 0;
  let budget = 0;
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
    const r = w1Check(state, seat, opts);
    const ex = w1Exact(state, seat, { ...opts, maxNodes: args.maxNodes });
    if (r.w1) staticW1++;
    if (ex.w1) exactW1++;
    if (ex.budgetExceeded) budget++;
    const mismatch = ex.w1 !== r.w1 && !ex.budgetExceeded;
    if (mismatch) mismatches++;
    rows.push({
      node,
      turn,
      seat,
      staticW1: r.w1,
      exactW1: ex.w1,
      exactNodes: ex.nodes,
      budgetExceeded: ex.budgetExceeded,
      mismatch,
    });
  }

  const pct = (x: number) => ((x / Math.max(rows.length, 1)) * 100).toFixed(1) + '%';
  if (args.json) {
    console.log(
      JSON.stringify(
        {
          run: args.run,
          sampled: rows.length,
          attempts,
          skipped,
          staticW1,
          exactW1,
          mismatches,
          budgetExceeded: budget,
          rows,
        },
        null,
        2,
      ),
    );
    return;
  }
  console.log(`run ${args.run}｜抽样 ${rows.length}（尝试 ${attempts}，跳过 ${skipped}）`);
  console.log(`static W1: ${staticW1} (${pct(staticW1)})`);
  console.log(`exact  W1: ${exactW1} (${pct(exactW1)})`);
  console.log(`不一致: ${mismatches}｜exact 超预算: ${budget}`);
  for (const row of rows) {
    if (row.mismatch) {
      console.log(`  !! node ${row.node} turn ${row.turn} seat ${row.seat}: static=${row.staticW1} exact=${row.exactW1}`);
    }
  }
}

main();
