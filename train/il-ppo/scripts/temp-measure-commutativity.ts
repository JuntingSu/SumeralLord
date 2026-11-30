// temp-measure-commutativity.ts — 只读度量：一局日志里，阶段内动作序列的顺序相关性。
//
// 阶段访问 = 从静止态（ACTION / ADD_POINT）起连续应用的意图序列，直到 (phase, seat, turn) 改变的那条（含）。
//
// 两种判据：
//  A. 全排列：把整个访问序列全排列（n≤6）或采样（n>6，恒含恒等排列），用权威 reducer 从访问起点重放。
//     order_free ⟺ 合法排列 ≥2 且终局指纹去重后 == 1。
//  B. 链间交叉（对应"宏动作"）：按地块血缘（to_i == from_j）把动作归入"单位链"，链内顺序固定，
//     只随机交叉链间顺序（拓扑洗牌）。interleave_free ⟺ 所有合法交叉终局一致。
//     同时报告"开局可选动作数"（= 链数），即"第一步有多少个同样正确的选择"。
//
// 用法：npx tsx il-ppo/scripts/temp-measure-commutativity.ts [games=40] [from=4461] [seed=0]
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyIntent, initState } from '@dl/shared';
import type { GameState, PlayerIntent } from '@dl/shared';
import { parseLogText } from '../env/env.js';

const TRAIN_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const logsDir = path.join(TRAIN_ROOT, 'v1', 'runs', 'logs');
const N_GAMES = Number(process.argv[2] ?? '40');
const FROM_GAME = Number(process.argv[3] ?? '4461');
const SEED = Number(process.argv[4] ?? '0');
const MAX_PERM = 720;
const MAX_INTERLEAVE = 200;

interface Item {
  intent: PlayerIntent;
  seat: number;
}

function keyOf(s: GameState): string {
  return JSON.stringify([
    s.turn,
    s.currentSeat,
    s.phase,
    s.finished,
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

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function allPerms(n: number): number[][] {
  const out: number[][] = [];
  const cur: number[] = [];
  const used = new Array(n).fill(false);
  const rec = (): void => {
    if (cur.length === n) {
      out.push(cur.slice());
      return;
    }
    for (let i = 0; i < n; i++) {
      if (used[i]) continue;
      used[i] = true;
      cur.push(i);
      rec();
      cur.pop();
      used[i] = false;
    }
  };
  rec();
  return out;
}

function shuffleIdx(n: number, rng: () => number): number[] {
  const a = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** 全排列集合：n≤6 全枚举；否则恒等 + 相邻交换 + 随机采样 */
function fullOrders(n: number, rng: () => number): number[][] {
  if (n <= 6) return allPerms(n);
  const out: number[][] = [Array.from({ length: n }, (_, i) => i)];
  for (let i = 0; i + 1 < n; i++) {
    const a = Array.from({ length: n }, (_, k) => k);
    [a[i], a[i + 1]] = [a[i + 1], a[i]];
    out.push(a);
  }
  while (out.length < MAX_PERM) out.push(shuffleIdx(n, rng));
  return out;
}

/** 链分解：to_i == from_j 视为同一单位线程（并查集），链内保持原序 */
function chainsOf(visit: Item[]): number[][] {
  const n = visit.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x])));
  const union = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };
  const tile2act = new Map<number, number>();
  for (let j = 0; j < n; j++) {
    const it = visit[j].intent as { from?: number; to?: number; coordinate?: number };
    const from = it.from ?? it.coordinate;
    const to = it.to ?? it.coordinate;
    if (from === undefined || to === undefined) continue;
    const prev = tile2act.get(from);
    if (prev !== undefined) union(prev, j);
    if (from === to) {
      // 加点：同坐标归为一线程
      const prevSame = tile2act.get(to);
      if (prevSame !== undefined) union(prevSame, j);
      tile2act.set(to, j);
    } else {
      tile2act.set(to, j);
    }
  }
  const groups = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r)!.push(i);
  }
  return [...groups.values()]; // 每组内已按原序
}

function interleavings(chains: number[][], rng: () => number, count: number): number[][] {
  const out: number[][] = [];
  const total = chains.reduce((a, c) => a + c.length, 0);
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

interface Acc {
  visits: number;
  visitsGE2: number;
  members: number;
  sizeSum: number;
  maxSize: number;
  fullFree: number;
  fullSensitive: number;
  fullUnique: number;
  membersFullFree: number;
  ilFree: number;
  ilSensitive: number;
  ilInfeasible: number;
  membersIlFree: number;
  membersIlSame: number;
  membersIlSensitive: number;
  chainSum: number;
  chainMax: number;
  ilSameMultiset: number;
}

const newAcc = (): Acc => ({
  visits: 0, visitsGE2: 0, members: 0, sizeSum: 0, maxSize: 0,
  fullFree: 0, fullSensitive: 0, fullUnique: 0, membersFullFree: 0,
  ilFree: 0, ilSensitive: 0, ilInfeasible: 0, membersIlFree: 0,
  membersIlSame: 0, membersIlSensitive: 0,
  chainSum: 0, chainMax: 0, ilSameMultiset: 0,
});

const acc: Record<string, Acc> = { ACTION: newAcc(), ADD_POINT: newAcc() };
const rng = mulberry32(SEED);

function classify(visit: Item[], start: GameState): void {
  const phase = start.phase === 'ADD_POINT' ? 'ADD_POINT' : 'ACTION';
  const a = acc[phase];
  const n = visit.length;
  a.visits++;
  a.members += n;
  a.sizeSum += n;
  a.maxSize = Math.max(a.maxSize, n);
  if (n < 2) return;
  a.visitsGE2++;

  // A. 全排列
  const keys = new Set<string>();
  let valid = 0;
  for (const ord of fullOrders(n, rng)) {
    const end = replay(start, ord.map((i) => visit[i]));
    if (!end) continue;
    valid++;
    keys.add(keyOf(end));
  }
  if (valid <= 1) a.fullUnique++;
  else if (keys.size === 1) {
    a.fullFree++;
    a.membersFullFree += n;
  } else a.fullSensitive++;

  // B. 链间交叉：SWITCH_PHASE 是"结束阶段"的终结符，必须恒置末（不可参与交叉）
  const isSwitch = (it: Item): boolean => it.intent.intentType === 'SWITCH_PHASE';
  const terminator: Item[] = visit.length > 0 && isSwitch(visit[visit.length - 1]) ? [visit[visit.length - 1]] : [];
  const body: Item[] = terminator.length > 0 ? visit.slice(0, -1) : visit.slice();
  const chains = chainsOf(body);
  a.chainSum += chains.length;
  a.chainMax = Math.max(a.chainMax, chains.length);
  if (body.length >= 2) {
    const ik = new Set<string>();
    let iv = 0;
    let anyRej = false;
    for (const ord of interleavings(chains, rng, Math.min(MAX_INTERLEAVE, 200))) {
      const seq = [...ord.map((i) => body[i]), ...terminator];
      const end = replay(start, seq);
      if (!end) {
        anyRej = true;
        continue;
      }
      iv++;
      ik.add(keyOf(end));
    }
    if (anyRej) a.ilInfeasible++;
    if (iv >= 2 && ik.size === 1 && !anyRej) {
      a.ilFree++;
      a.membersIlFree += n;
    } else if (iv >= 2 && ik.size === 1 && anyRej) {
      a.ilSameMultiset++; // 结果一致，但存在不可行的交叉（资源争用，改变不了结局）
      a.membersIlSame += n;
    } else {
      a.ilSensitive++;
      a.membersIlSensitive += n;
    }
  } else {
    // body 只有 1 个动作：无交叉可言（终结符强制唯一）
    a.ilFree++;
    a.membersIlFree += n;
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
  let i = 0;
  const intents = parsed.intents;
  while (i < intents.length && !state.finished) {
    if (state.phase !== 'ACTION' && state.phase !== 'ADD_POINT') break;
    const start = state;
    const visit: Item[] = [];
    while (i < intents.length) {
      const it = intents[i];
      const res = applyIntent(state, { actor: { kind: 'PLAYER', seat: it.fromSeat }, intent: it.intent });
      if (!res.ok) {
        i++;
        continue;
      }
      const before = posKey(state);
      visit.push({ intent: it.intent, seat: it.fromSeat });
      state = res.state;
      i++;
      if (posKey(state) !== before) break;
    }
    if (visit.length > 0) classify(visit, start);
  }
}

const pct = (x: number, d: number): string => (d > 0 ? ((x / d) * 100).toFixed(1) + '%' : 'n/a');

function report(): void {
  console.log('==================== 阶段内顺序相关性 ====================');
  for (const phase of ['ACTION', 'ADD_POINT']) {
    const a = acc[phase];
    console.log(`\n--- ${phase} ---`);
    console.log(`阶段访问=${a.visits}（≥2 动作=${a.visitsGE2}）  动作拍=${a.members}`);
    console.log(`访问长度：均值=${(a.sizeSum / Math.max(1, a.visits)).toFixed(2)} 最大=${a.maxSize}  单位链数：均值=${(a.chainSum / Math.max(1, a.visitsGE2)).toFixed(2)} 最大=${a.chainMax}`);
    console.log(`A 全排列：顺序无关=${a.fullFree}(${pct(a.fullFree, a.visitsGE2)}) 顺序相关=${a.fullSensitive} 仅一种可行=${a.fullUnique}`);
    const same = a.ilFree + a.ilSameMultiset;
    const sameM = a.membersIlFree + a.membersIlSame;
    console.log(`B 链间交叉：结局与顺序无关=${a.ilFree}(${pct(a.ilFree, a.visitsGE2)}) 结局随顺序变=${a.ilSensitive} 存在不可行交叉=${a.ilInfeasible}`);
    console.log(`C 合并：结局不受顺序影响=${same}/${a.visitsGE2} (${pct(same, a.visitsGE2)})  结局随顺序改变=${a.ilSensitive} (${pct(a.ilSensitive, a.visitsGE2)})`);
    console.log(`★ 拍数占比：全排列无关=${pct(a.membersFullFree, a.members)}  结局不受顺序影响=${pct(sameM, a.members)}  结局随顺序改变=${pct(a.membersIlSensitive, a.members)}`);
  }
}

function main(): void {
  const files = readdirSync(logsDir)
    .filter((f) => /^game-(\d+)\.jsonl$/.test(f))
    .map((f) => ({ f, n: parseInt(f.match(/^game-(\d+)/)![1], 10) }))
    .filter((x) => x.n >= FROM_GAME)
    .sort((a, b) => a.n - b.n)
    .slice(0, N_GAMES);
  console.log(`[measure] 局数=${files.length} from game-${String(FROM_GAME).padStart(6, '0')}`);
  let done = 0;
  for (const { f, n } of files) {
    runGame(readFileSync(path.join(logsDir, f), 'utf8'));
    if (++done % 10 === 0) console.log(`[measure] ${done}/${files.length} (game-${String(n).padStart(6, '0')})`);
  }
  console.log(`[measure] 完成 ${done} 局`);
  report();
}

main();
