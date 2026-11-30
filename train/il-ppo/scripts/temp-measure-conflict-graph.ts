// temp-measure-conflict-graph.ts — 只读度量：行动阶段的"争议"是否是局部成对的（同格/邻格争用）。
//
// 对每个行动阶段访问（去掉末尾 SWITCH 终结符后的 body），做逐对交换重放：
//   pair(i,j) 冲突 ⟺ 交换 i,j 后 ① 意图被拒 或 ② 阶段末结局与人类不同。
// 再按两条动作触及地块 {from,to} 的最小 hex 距离把冲突对分桶：0=同格 1=相邻 ≥2=远离。
// 并统计冲突图的连通分量（=「排序决策」的规模）、冲突对的序位跨度（=是否"局部成段"）。
//
// 用法：npx tsx il-ppo/scripts/temp-measure-conflict-graph.ts [games=40] [from=4461] [seed=0]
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

function allPermsIdx(k: number): number[][] {
  const out: number[][] = [];
  const cur: number[] = [];
  const used = new Array(k).fill(false);
  const rec = (): void => {
    if (cur.length === k) { out.push(cur.slice()); return; }
    for (let i = 0; i < k; i++) {
      if (used[i]) continue;
      used[i] = true; cur.push(i); rec(); cur.pop(); used[i] = false;
    }
  };
  rec();
  return out;
}

interface Stats {
  visits: number;
  visitsGE2: number;
  noConflict: number;
  conflictVisits: number;
  conflictLocalOnly: number;
  conflictHasDistant: number;
  pairTotal: number;
  pairReject: number;
  pairOutcome: number;
  bucket0: number;
  bucket1: number;
  bucket2: number;
  compHist: Map<number, number>;
  maxComp: number;
  spanHist: Map<number, number>;
  maxSpan: number;
  realOrderDecisions: number; // 分量内不同顺序导致不同结局的分量数
  inertComponents: number; // 分量内顺序无关的分量数
}

const st: Stats = {
  visits: 0, visitsGE2: 0, noConflict: 0, conflictVisits: 0, conflictLocalOnly: 0, conflictHasDistant: 0,
  pairTotal: 0, pairReject: 0, pairOutcome: 0, bucket0: 0, bucket1: 0, bucket2: 0,
  compHist: new Map(), maxComp: 0, spanHist: new Map(), maxSpan: 0, realOrderDecisions: 0, inertComponents: 0,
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
  const tiles = body.map(tilesOf);

  // 逐对交换
  const pairs: Array<{ i: number; j: number; kind: 'reject' | 'outcome' }> = [];
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const seq = body.slice();
      [seq[i], seq[j]] = [seq[j], seq[i]];
      const end = replay(start, [...seq, ...term]);
      st.pairTotal++;
      if (!end) {
        pairs.push({ i, j, kind: 'reject' });
        st.pairReject++;
      } else if (keyOf(end) !== humanKey) {
        pairs.push({ i, j, kind: 'outcome' });
        st.pairOutcome++;
      }
    }
  }

  if (pairs.length === 0) {
    st.noConflict++;
    return;
  }
  st.conflictVisits++;

  // 冲突对的地块距离分桶
  let hasDistant = false;
  for (const p of pairs) {
    const d = minDist(tiles[p.i], tiles[p.j], geo);
    if (d === 0) st.bucket0++;
    else if (d === 1) st.bucket1++;
    else {
      st.bucket2++;
      hasDistant = true;
    }
    const span = p.j - p.i;
    st.spanHist.set(span, (st.spanHist.get(span) ?? 0) + 1);
    st.maxSpan = Math.max(st.maxSpan, span);
  }
  if (hasDistant) st.conflictHasDistant++;
  else st.conflictLocalOnly++;

  // 连通分量（并查集）
  const parent = Array.from({ length: n }, (_, k) => k);
  const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x])));
  for (const p of pairs) {
    const a = find(p.i), b = find(p.j);
    if (a !== b) parent[b] = a;
  }
  const groups = new Map<number, number[]>();
  for (const p of pairs) {
    const r = find(p.i);
    if (!groups.has(r)) groups.set(r, []);
    if (!groups.get(r)!.includes(p.i)) groups.get(r)!.push(p.i);
    if (!groups.get(r)!.includes(p.j)) groups.get(r)!.push(p.j);
  }
  for (const [r, idxs] of groups) {
    // 分量内成员（补齐与被冲突点同分量的其它索引：仅取冲突涉及的）
    const comp = [...new Set([...idxs, ...([r]).flat()])].sort((a, b) => a - b);
    const k = comp.length;
    st.compHist.set(k, (st.compHist.get(k) ?? 0) + 1);
    st.maxComp = Math.max(st.maxComp, k);
    // 分量内枚举顺序，看结局是否变化
    const keys = new Set<string>();
    let ok = 0;
    const orders = k <= 6 ? allPermsIdx(k) : Array.from({ length: 100 }, () => {
      const a = Array.from({ length: k }, (_, x) => x);
      for (let z = a.length - 1; z > 0; z--) { const y = Math.floor(rng() * (z + 1)); [a[z], a[y]] = [a[y], a[z]]; }
      return a;
    });
    for (const ord of orders) {
      const seq = body.slice();
      ord.forEach((src, pos) => { seq[comp[pos]] = body[comp[src]]; });
      const end = replay(start, [...seq, ...term]);
      if (!end) continue;
      ok++;
      keys.add(keyOf(end));
    }
    if (keys.size > 1) st.realOrderDecisions++;
    else if (keys.size === 1) st.inertComponents++;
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
  console.log('==================== 行动阶段冲突图（逐对交换） ====================');
  console.log(`阶段访问=${st.visits}（≥2 动作=${st.visitsGE2}）`);
  console.log(`\n零冲突访问=${st.noConflict} (${pct(st.noConflict, st.visitsGE2)} of ≥2)  有冲突访问=${st.conflictVisits}`);
  console.log(`  冲突但全部"同格/邻格"=${st.conflictLocalOnly} (${pct(st.conflictLocalOnly, st.conflictVisits)} of 冲突)  含"远离格"冲突=${st.conflictHasDistant} (${pct(st.conflictHasDistant, st.conflictVisits)})`);
  console.log(`\n冲突对数：总=${st.pairTotal} 判为冲突=${st.pairReject + st.pairOutcome}（被拒 ${st.pairReject} / 结局不同 ${st.pairOutcome}）`);
  console.log(`  冲突对地块距离：同格=${st.bucket0} 相邻=${st.bucket1} 远离(≥2)=${st.bucket2}`);
  const ch = [...st.compHist.entries()].sort((a, b) => a[0] - b[0]);
  console.log(`\n冲突连通分量大小分布: ${ch.map(([k, v]) => `${k}:${v}`).join(' ')}  最大=${st.maxComp}`);
  console.log(`  分量内顺序会改变结局的=${st.realOrderDecisions}  顺序无关的（争用但无影响）=${st.inertComponents}`);
  const sh = [...st.spanHist.entries()].sort((a, b) => a[0] - b[0]);
  console.log(`\n冲突对序位跨度分布: ${sh.map(([k, v]) => `${k}:${v}`).join(' ')}  最大跨度=${st.maxSpan}`);
}

function main(): void {
  const files = readdirSync(logsDir)
    .filter((f) => /^game-(\d+)\.jsonl$/.test(f))
    .map((f) => ({ f, n: parseInt(f.match(/^game-(\d+)/)![1], 10) }))
    .filter((x) => x.n >= FROM_GAME)
    .sort((a, b) => a.n - b.n)
    .slice(0, N_GAMES);
  console.log(`[conflict] 局数=${files.length} from game-${String(FROM_GAME).padStart(6, '0')}`);
  let done = 0;
  for (const { f, n } of files) {
    runGame(readFileSync(path.join(logsDir, f), 'utf8'));
    if (++done % 10 === 0) console.log(`[conflict] ${done}/${files.length} (game-${String(n).padStart(6, '0')})`);
  }
  console.log(`[conflict] 完成 ${done} 局`);
  report();
}

main();
