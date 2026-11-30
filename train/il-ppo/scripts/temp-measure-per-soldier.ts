// temp-measure-per-soldier.ts — 只读度量：按"兵"划分宏动作后，各阶段的实际形状
//   ACTION：把阶段访问（去掉末尾 SWITCH）的意图按地块血缘（to_i == from_j）分线程 = 每个兵一条移动链，
//           统计「每访问线程数」「每个线程的步数」分布。
//   ADD_POINT：把意图按 coordinate 归并求和 = 每个兵获得的点数，统计「每访问受点兵数」「每个兵的点数」
//           「预算使用率」「点数用尽(自动结束) vs 剩余点数(SWITCH 结束)」。
// 用法：npx tsx il-ppo/scripts/temp-measure-per-soldier.ts [games=40] [from=4461]
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyIntent, initState } from '@dl/shared';
import type { GameState } from '@dl/shared';
import { parseLogText } from '../env/env.js';

const TRAIN_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const logsDir = path.join(TRAIN_ROOT, 'v1', 'runs', 'logs');
const N_GAMES = Number(process.argv[2] ?? '40');
const FROM_GAME = Number(process.argv[3] ?? '4461');

interface Item {
  intent: { intentType: string; from?: number; to?: number; coordinate?: number; amount?: number };
  seat: number;
}

const posKey = (s: GameState): string => `${s.phase}|${s.currentSeat}|${s.turn}`;

function apply(state: GameState, it: Item): GameState | null {
  const r = applyIntent(state, { actor: { kind: 'PLAYER', seat: it.seat }, intent: it.intent as never });
  return r.ok ? r.state : null;
}

/** 地块血缘线程：to_i == from_j → 同一兵线程 */
function chainCounts(body: Item[]): number[] {
  const n = body.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x])));
  const t2a = new Map<number, number>();
  for (let j = 0; j < n; j++) {
    const o = body[j].intent;
    const from = o.from ?? o.coordinate;
    const to = o.to ?? o.coordinate;
    if (from === undefined || to === undefined) continue;
    const prev = t2a.get(from);
    if (prev !== undefined) {
      const a = find(prev), b = find(j);
      if (a !== b) parent[b] = a;
    }
    t2a.set(to, j);
  }
  const m = new Map<number, number>();
  for (let i = 0; i < n; i++) m.set(find(i), (m.get(find(i)) ?? 0) + 1);
  return [...m.values()];
}

const hist = (m: Map<number, number>, cap = 40): string =>
  [...m.entries()].sort((a, b) => a[0] - b[0]).slice(0, cap).map(([k, v]) => `${k}:${v}`).join(' ');
const bump = (m: Map<number, number>, k: number): void => m.set(k, (m.get(k) ?? 0) + 1);

const A = {
  visits: 0, empty: 0, chainsPerVisit: new Map<number, number>(), chainLen: new Map<number, number>(),
  members: 0, chains: 0, maxChains: 0, maxLen: 0,
};
const P = {
  visits: 0, soldiersPerVisit: new Map<number, number>(), amountPerSoldier: new Map<number, number>(),
  util: [] as number[], spentAll: 0, leftover: 0, zeroAdd: 0, totalAddIntents: 0, maxAmount: 0,
};

function runGame(text: string): void {
  const parsed = parseLogText(text);
  if (!parsed) return;
  let state = initState({
    map: parsed.start.map,
    seatAssignments: parsed.start.seatAssignments,
    timeSettings: parsed.start.timeSettings,
    seed: parsed.start.seed,
  }).state;
  let i = 0;
  const intents = parsed.intents;
  while (i < intents.length && !state.finished) {
    if (state.phase !== 'ACTION' && state.phase !== 'ADD_POINT') break;
    const phase = state.phase;
    const pointsAtStart = state.forces.find((f) => f.seat === state.currentSeat)?.points ?? 0;
    const body: Item[] = [];
    while (i < intents.length) {
      const it = intents[i];
      const r = applyIntent(state, { actor: { kind: 'PLAYER', seat: it.fromSeat }, intent: it.intent });
      if (!r.ok) { i++; continue; }
      const before = posKey(state);
      if (it.intent.intentType !== 'SWITCH_PHASE') body.push({ intent: it.intent as Item['intent'], seat: it.fromSeat });
      state = r.state;
      i++;
      if (posKey(state) !== before) break;
    }
    if (phase === 'ACTION') {
      A.visits++;
      if (body.length === 0) { A.empty++; continue; }
      const lens = chainCounts(body);
      A.members += body.length;
      A.chains += lens.length;
      A.maxChains = Math.max(A.maxChains, lens.length);
      bump(A.chainsPerVisit, lens.length);
      for (const L of lens) { bump(A.chainLen, L); A.maxLen = Math.max(A.maxLen, L); }
    } else {
      P.visits++;
      const byCoord = new Map<number, number>();
      for (const it of body) {
        const c = it.intent.coordinate!;
        byCoord.set(c, (byCoord.get(c) ?? 0) + (it.intent.amount ?? 0));
      }
      P.totalAddIntents += body.length;
      if (byCoord.size === 0) P.zeroAdd++;
      bump(P.soldiersPerVisit, byCoord.size);
      const total = [...byCoord.values()].reduce((a, b) => a + b, 0);
      for (const v of byCoord.values()) { bump(P.amountPerSoldier, v); P.maxAmount = Math.max(P.maxAmount, v); }
      if (pointsAtStart > 0) P.util.push(total / pointsAtStart);
      if (total >= pointsAtStart) P.spentAll++; else P.leftover++;
    }
  }
}

function main(): void {
  const files = readdirSync(logsDir)
    .filter((f) => /^game-(\d+)\.jsonl$/.test(f))
    .map((f) => ({ f, n: parseInt(f.match(/^game-(\d+)/)![1], 10) }))
    .filter((x) => x.n >= FROM_GAME)
    .sort((a, b) => a.n - b.n)
    .slice(0, N_GAMES);
  console.log(`[per-soldier] 局数=${files.length} from game-${String(FROM_GAME).padStart(6, '0')}`);
  let done = 0;
  for (const { f } of files) { runGame(readFileSync(path.join(logsDir, f), 'utf8')); if (++done % 20 === 0) console.log(`[per-soldier] ${done}/${files.length}`); }

  console.log('\n==================== ACTION：按兵线程（宏动作）====================');
  console.log(`阶段访问=${A.visits}（其中空访问=${A.empty}）  动作拍=${A.members}  线程数=${A.chains}`);
  console.log(`每访问线程数：均值=${(A.chains / Math.max(1, A.visits)).toFixed(2)}  最大=${A.maxChains}`);
  console.log(`  分布: ${hist(A.chainsPerVisit, 15)}`);
  console.log(`每线程步数：均值=${(A.members / Math.max(1, A.chains)).toFixed(2)}  最大=${A.maxLen}`);
  console.log(`  分布: ${hist(A.chainLen, 20)}`);

  console.log('\n==================== ADD_POINT：按兵加点 ====================');
  console.log(`阶段访问=${P.visits}  加点意图=${P.totalAddIntents}  零加点访问=${P.zeroAdd}`);
  console.log(`每访问受点兵数：均值=${([...P.soldiersPerVisit.entries()].reduce((a, [k, v]) => a + k * v, 0) / Math.max(1, P.visits)).toFixed(2)}`);
  console.log(`  分布: ${hist(P.soldiersPerVisit, 15)}`);
  const amtAvg = [...P.amountPerSoldier.entries()].reduce((a, [k, v]) => a + k * v, 0) / Math.max(1, [...P.amountPerSoldier.values()].reduce((a, b) => a + b, 0));
  console.log(`每兵点数：均值=${amtAvg.toFixed(2)}  最大=${P.maxAmount}`);
  console.log(`  分布: ${hist(P.amountPerSoldier, 25)}`);
  const utilAvg = P.util.reduce((a, b) => a + b, 0) / Math.max(1, P.util.length);
  console.log(`预算使用率 均值=${(utilAvg * 100).toFixed(1)}%  用尽(自动结束)=${P.spentAll}  有剩余(SWITCH 结束)=${P.leftover}`);
}

main();
