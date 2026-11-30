// temp-measure-contention.ts — 只读度量：行动阶段里"真正需要决策的顺序"有多大、长什么样。
//
// 口径（关键）：先把阶段内的动作按地块血缘（to_i == from_j）归入"单位链"——链内顺序是物理强制的、
// 不属于决策。随后：
//   ① 对全部"保持链内顺序"的交叉排列（拓扑序）重放 → 数阶段末结局的种数。
//      种数 == 1 ⟺ 结局只由动作**集合**决定（无排序决策）；>1 ⟺ 存在真实排序决策。
//   ② 沿人类顺序做相邻交换（相邻两拍若不在同一链，即为结构独立对）：
//      被拒 = 结构性依赖；合法且结局相同 = 可交换；合法但结局不同 = **争用对**（真决策）。
//   ③ 对争用对按两条动作触及地块 {from,to} 的最小 hex 距离分桶（0=同格 1=相邻 ≥2=远离），
//      并对争用对做连通分量 → 每个分量的规模就是"这一个排序决策要定几个动作的先后"。
//
// 用法：npx tsx il-ppo/scripts/temp-measure-contention.ts [games=40] [from=4461] [seed=0]
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyIntent, hexDistance, initState } from '@dl/shared';
import type { BoardGeometry, GameState, PlayerIntent } from '@dl/shared';
import { parseLogText } from '../env/env.js';

const TRAIN_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const logsDir = path.join(TRAIN_ROOT, 'v1', 'runs', 'logs');
const N_GAMES = Number(process.argv[2] ?? '40');
const FROM_GAME = Number(process.argv[3] ?? '4461');
const SEED = Number(process.argv[4] ?? '0');
const MAX_IL = 300;

interface Item {
  intent: PlayerIntent;
  seat: number;
}

function keyOf(s: GameState): string {
  return JSON.stringify([
    s.turn, s.currentSeat, s.phase, s.finished,
    s.forces.map((f) => [f.seat, f.points, f.alive ? 1 : 0, f.exists ? 1 : 0]),
    s.tiles.map((t) =>
      t.soldier
        ? [t.soldier.owner, t.soldier.strength, t.soldier.isLinked ? 1 : 0, t.soldier.hasMovement ? 1 : 0, t.soldier.counter]
        : null,
    ),
  ]);
}

const posKey = (s: GameState): string => `${s.phase}|${s.currentSeat}|${s.turn}`;

function apply(state: GameState, it: Item): GameState | null {
  const r = applyIntent(state, { actor: { kind: 'PLAYER', seat: it.seat }, intent: it.intent });
  return r.ok ? r.state : null;
}

function replay(state: GameState, seq: Item[]): GameState | null {
  let s = state;
  for (const it of seq) {
    const n = apply(s, it);
    if (!n) return null;
    s = n;
  }
  return s;
}

function tilesOf(it: Item): number[] {
  const o = it.intent as { from?: number; to?: number; coordinate?: number };
  const out: number[] = [];
  if (o.from !== undefined) out.push(o.from);
  if (o.to !== undefined) out.push(o.to);
  if (o.coordinate !== undefined) out.push(o.coordinate);
  return out;
}

function minDist(a: number[], b: number[], geo: BoardGeometry): number {
  let best = 99;
  for (const x of a) for (const y of b) best = Math.min(best, hexDistance(x, y, geo));
  return best;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 地块血缘链：to_i == from_j（含加点同坐标）→ 同一链；链内保持原序 */
function chainsOf(body: Item[]): number[][] {
  const n = body.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x])));
  const union = (a: number, b: number): void => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };
  const tile2act = new Map<number, number>();
  for (let j = 0; j < n; j++) {
    const o = body[j].intent as { from?: number; to?: number; coordinate?: number };
    const from = o.from ?? o.coordinate;
    const to = o.to ?? o.coordinate;
    if (from === undefined || to === undefined) continue;
    const prev = tile2act.get(from);
    if (prev !== undefined) union(prev, j);
    tile2act.set(to, j);
  }
  const groups = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r)!.push(i);
  }
  return [...groups.values()];
}

function interleavings(chains: number[][], count: number): number[][] {
  const total = chains.reduce((a, c) => a + c.length, 0);
  const out: number[][] = [];
  for (let k = 0; k < count; k++) {
    const ptr = chains.map(() => 0);
    const seq: number[] = [];
    while (seq.length < total) {
      const ready: number[] = [];
      for (let i = 0; i < chains.length; i++) if (ptr[i] < chains[i].length) ready.push(i);
      const pick = ready[Math.floor(rng() * ready.length)];
      seq.push(chains[pick][ptr[pick]++]);
    }
    out.push(seq);
  }
  return out;
}

interface Stats {
  visits: number;
  visitsGE2: number;
  contentOnly: number; // 结局只由集合决定
  orderingDecision: number; // 存在真实排序决策
  membersContentOnly: number;
  membersOrdering: number;
  chainSum: number;
  outcomeCountSum: number;
  maxOutcomes: number;
  adjCommute: number;
  adjStructural: number;
  adjContention: number;
  bucket0: number;
  bucket1: number;
  bucket2: number;
  compHist: Map<number, number>;
  maxComp: number;
  contentionPairsPerVisit: Map<number, number>;
}

const st: Stats = {
  visits: 0, visitsGE2: 0, contentOnly: 0, orderingDecision: 0,
  membersContentOnly: 0, membersOrdering: 0, chainSum: 0, outcomeCountSum: 0, maxOutcomes: 0,
  adjCommute: 0, adjStructural: 0, adjContention: 0, bucket0: 0, bucket1: 0, bucket2: 0,
  compHist: new Map(), maxComp: 0, contentionPairsPerVisit: new Map(),
};

const rng = mulberry32(SEED);

function classifyVisit(visit: Item[], start: GameState, geo: BoardGeometry): void {
  const isSwitch = (it: Item): boolean => it.intent.intentType === 'SWITCH_PHASE';
  const term: Item[] = visit.length > 0 && isSwitch(visit[visit.length - 1]) ? [visit[visit.length - 1]] : [];
  const body = term.length > 0 ? visit.slice(0, -1) : visit.slice();
  const n = body.length;
  st.visits++;
  if (n < 2) return;
  st.visitsGE2++;

  const humanEnd = replay(start, visit);
  const humanKey = humanEnd ? keyOf(humanEnd) : '';
  const chains = chainsOf(body);
  st.chainSum += chains.length;

  // ① 拓扑序下的结局种数
  const keys = new Set<string>();
  for (const ord of interleavings(chains, MAX_IL)) {
    const end = replay(start, [...ord.map((i) => body[i]), ...term]);
    if (end) keys.add(keyOf(end));
  }
  st.outcomeCountSum += keys.size;
  st.maxOutcomes = Math.max(st.maxOutcomes, keys.size);
  if (keys.size <= 1) {
    st.contentOnly++;
    st.membersContentOnly += n;
  } else {
    st.orderingDecision++;
    st.membersOrdering += n;
  }

  // ② 沿人类顺序的相邻交换
  const cparent = Array.from({ length: n }, (_, i) => i);
  const cfind = (x: number): number => (cparent[x] === x ? x : (cparent[x] = cfind(cparent[x])));
  let cCount = 0;
  for (let t = 0; t + 1 < n; t++) {
    const seq = body.slice();
    [seq[t], seq[t + 1]] = [seq[t + 1], seq[t]];
    const end = replay(start, [...seq, ...term]);
    if (!end) {
      st.adjStructural++;
      continue;
    }
    if (keyOf(end) === humanKey) {
      st.adjCommute++;
      continue;
    }
    st.adjContention++;
    cCount++;
    const d = minDist(tilesOf(body[t]), tilesOf(body[t + 1]), geo);
    if (d === 0) st.bucket0++;
    else if (d === 1) st.bucket1++;
    else st.bucket2++;
    const a = cfind(t), b = cfind(t + 1);
    if (a !== b) cparent[b] = a;
  }
  st.contentionPairsPerVisit.set(cCount, (st.contentionPairsPerVisit.get(cCount) ?? 0) + 1);
  if (cCount > 0) {
    // 争用连通分量：只按"真争用"边合并，分量规模 = 该排序决策涉及的动作数
    const nodes = new Set<number>();
    for (let t = 0; t + 1 < n; t++) {
      if (cfind(t) === cfind(t + 1)) {
        nodes.add(t);
        nodes.add(t + 1);
      }
    }
    const comp = new Map<number, number>();
    for (const v of nodes) {
      const r = cfind(v);
      comp.set(r, (comp.get(r) ?? 0) + 1);
    }
    for (const [, size] of comp) {
      if (size < 2) continue;
      st.compHist.set(size, (st.compHist.get(size) ?? 0) + 1);
      st.maxComp = Math.max(st.maxComp, size);
    }
  }
}

function runGame(text: string): void {
  const parsed = parseLogText(text);
  if (!parsed) return;
  const init = initState({
    map: parsed.start.map,
    seatAssignments: parsed.start.seatAssignments,
    timeSettings: parsed.start.timeSettings,
    seed: parsed.start.seed,
  });
  let state = init.state;
  const geo: BoardGeometry = { rows: state.rows, columns: state.columns, cylindrical: state.cylindrical };
  let i = 0;
  const intents = parsed.intents;
  while (i < intents.length && !state.finished) {
    if (state.phase !== 'ACTION' && state.phase !== 'ADD_POINT') break;
    const phase = state.phase;
    const start = state;
    const visit: Item[] = [];
    while (i < intents.length) {
      const it = intents[i];
      const res = applyIntent(state, { actor: { kind: 'PLAYER', seat: it.fromSeat }, intent: it.intent });
      if (!res.ok) { i++; continue; }
      const before = posKey(state);
      visit.push({ intent: it.intent, seat: it.fromSeat });
      state = res.state;
      i++;
      if (posKey(state) !== before) break;
    }
    if (visit.length > 0 && phase === 'ACTION') classifyVisit(visit, start, geo);
  }
}

const pct = (x: number, d: number): string => (d > 0 ? ((x / d) * 100).toFixed(1) + '%' : 'n/a');

function report(): void {
  console.log('==================== 行动阶段：真实排序决策的规模 ====================');
  console.log(`阶段访问=${st.visits}（body≥2=${st.visitsGE2}）  单位链数均值=${(st.chainSum / Math.max(1, st.visitsGE2)).toFixed(2)}`);
  console.log(`\n结局种数（拓扑序下）：均值=${(st.outcomeCountSum / Math.max(1, st.visitsGE2)).toFixed(3)} 最大=${st.maxOutcomes}`);
  console.log(`  只由动作集合决定（无排序决策）=${st.contentOnly} (${pct(st.contentOnly, st.visitsGE2)})  存在排序决策=${st.orderingDecision} (${pct(st.orderingDecision, st.visitsGE2)})`);
  console.log(`  样本加权：集合决定=${pct(st.membersContentOnly, st.membersContentOnly + st.membersOrdering)}  有排序决策=${pct(st.membersOrdering, st.membersContentOnly + st.membersOrdering)}`);
  const tot = st.adjCommute + st.adjStructural + st.adjContention;
  console.log(`\n相邻对测试（n-1 个/访问）：可交换=${st.adjCommute} (${pct(st.adjCommute, tot)}) 结构性依赖被拒=${st.adjStructural} (${pct(st.adjStructural, tot)}) 真争用=${st.adjContention} (${pct(st.adjContention, tot)})`);
  console.log(`  争用地块距离：同格=${st.bucket0} 相邻=${st.bucket1} 远离(≥2)=${st.bucket2}`);
  const ph = [...st.contentionPairsPerVisit.entries()].sort((a, b) => a[0] - b[0]);
  console.log(`\n每个访问的争用对数分布: ${ph.slice(0, 12).map(([k, v]) => `${k}:${v}`).join(' ')}`);
}

function main(): void {
  const files = readdirSync(logsDir)
    .filter((f) => /^game-(\d+)\.jsonl$/.test(f))
    .map((f) => ({ f, n: parseInt(f.match(/^game-(\d+)/)![1], 10) }))
    .filter((x) => x.n >= FROM_GAME)
    .sort((a, b) => a.n - b.n)
    .slice(0, N_GAMES);
  console.log(`[contention] 局数=${files.length} from game-${String(FROM_GAME).padStart(6, '0')}`);
  let done = 0;
  for (const { f, n } of files) {
    runGame(readFileSync(path.join(logsDir, f), 'utf8'));
    if (++done % 10 === 0) console.log(`[contention] ${done}/${files.length} (game-${String(n).padStart(6, '0')})`);
  }
  console.log(`[contention] 完成 ${done} 局`);
  report();
}

main();
