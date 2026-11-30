// negamax-probe.ts — 对已枚举图做「带折扣的 negamax 回溯」（方案 A）并体检
//
//   npx tsx train/exhaustive/scripts/negamax-probe.ts <runDir> [--sample=20000] [--json=out.json]
//
// 约定（与 store/scheduler 的标签视角一致）：
//   W(node) = 走出该节点的那一方（maker）最终获胜的程度 ∈ [-1, 1]
//   终局/代判/人工确认的节点 = 叶子，W = +1(优) / -1(劣)
//   未定义（撞上限 / abandoned / 叶子无标签）= 0（用户方案原样）
//   内部节点：W = -γ · max_{child} W(child)    （一阶 negamax，符号每层翻转）
//   γ 为每条边的传播系数，测试 {1, 0.95, 0.9, 0.8}
//
// 只读：nodes.bin / edges.bin / actions.bin / events.jsonl / meta.json。不打开 RunStore。
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { applyIntent } from '@dl/shared';
import type { GameState } from '@dl/shared';
import { INTENT_BYTES, decodeIntents } from '../lib/codec.js';
import { perspectiveOf } from '../lib/identity.js';
import { heuristicScore } from '../lib/score.js';

const NODE_BYTES = 24;
const EDGE_BYTES = 24;

const LABEL_NONE = 0;
const LABEL_GOOD = 1;
const LABEL_BAD = 2;
const LSTATE_CONFIRMED = 2;
const LSRC_TERMINAL = 1;
const LSRC_HUMAN = 2;
const LSRC_SCORE = 5;
const FLAG_ABANDONED = 8;

const GAMMAS = [1, 0.95, 0.9, 0.8];

function arg(name: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : undefined;
}
const positional = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const runDir = positional[0];
if (!runDir) {
  console.error('用法: npx tsx train/exhaustive/scripts/negamax-probe.ts <runDir> [--sample=20000] [--json=out.json]');
  process.exit(1);
}
const sampleN = Number(arg('sample') ?? 20000);
const jsonOut = arg('json') ? path.resolve(arg('json')!) : null;

interface Layers {
  n: number;
  e: number;
  turns: Uint16Array;
  parent: Int32Array;
  actOff: Uint32Array;
  actLen: Uint16Array;
  edgeChild: Uint32Array;
  outHead: Int32Array;
  outNext: Int32Array;
  actions: Buffer;
  meta: any;
}

function load(dir: string): Layers {
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
  const nodes = fs.readFileSync(path.join(dir, 'nodes.bin'));
  const edges = fs.readFileSync(path.join(dir, 'edges.bin'));
  const actions = fs.readFileSync(path.join(dir, 'actions.bin'));
  const n = Math.floor(nodes.length / NODE_BYTES);
  const e = Math.floor(edges.length / EDGE_BYTES);

  const turns = new Uint16Array(n);
  for (let i = 0; i < n; i++) turns[i] = nodes.readUInt16LE(i * NODE_BYTES + 16);

  const parent = new Int32Array(n).fill(-1);
  const actOff = new Uint32Array(n);
  const actLen = new Uint16Array(n);
  const edgeChild = new Uint32Array(e);
  const outHead = new Int32Array(n).fill(-1);
  const outNext = new Int32Array(e);

  for (let i = 0; i < e; i++) {
    const o = i * EDGE_BYTES;
    const p = edges.readUInt32LE(o);
    const c = edges.readUInt32LE(o + 8);
    edgeChild[i] = c;
    outNext[i] = outHead[p]!;
    outHead[p] = i;
    if (c < n && parent[c]! < 0) {
      parent[c] = p;
      actOff[c] = edges.readUInt32LE(o + 16);
      actLen[c] = edges.readUInt16LE(o + 20);
    }
  }
  return { n, e, turns, parent, actOff, actLen, edgeChild, outHead, outNext, actions, meta };
}

async function loadLabels(dir: string, n: number) {
  const labels = new Uint8Array(n);
  const lstate = new Uint8Array(n);
  const lsrc = new Uint8Array(n);
  const flags = new Uint8Array(n);

  const rl = readline.createInterface({
    input: fs.createReadStream(path.join(dir, 'events.jsonl'), { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });
  for await (const line of rl) {
    if (!line) continue;
    if (line.includes('"k":"label"')) {
      const ev = JSON.parse(line) as { node: number; v: 1 | 2; st: 1 | 2; src: number };
      const node = ev.node;
      if (node < 0 || node >= n) continue;
      const cur = labels[node]!;
      if (cur !== LABEL_NONE) {
        const curRank = lstate[node]! * 10 + (cur === LABEL_BAD ? 2 : 1);
        const newRank = ev.st * 10 + (ev.v === LABEL_BAD ? 2 : 1);
        if (newRank < curRank) continue;
      }
      labels[node] = ev.v;
      lstate[node] = ev.st;
      lsrc[node] = ev.src;
    } else if (line.includes('"k":"unable"')) {
      const ev = JSON.parse(line) as { node: number };
      if (ev.node >= 0 && ev.node < n) flags[ev.node] = flags[ev.node]! | FLAG_ABANDONED;
    }
  }
  return { labels, lstate, lsrc, flags };
}

function stateAt(node: number, L: Layers): GameState {
  const chain: number[] = [];
  let cur = node;
  for (let guard = 0; guard < 10000; guard++) {
    if (cur === L.meta.rootId) break;
    const p = L.parent[cur]!;
    if (p < 0) throw new Error(`node ${cur} 无法回溯到根`);
    chain.push(cur);
    cur = p;
  }
  let s: GameState = L.meta.rootState;
  for (let i = chain.length - 1; i >= 0; i--) {
    const id = chain[i]!;
    const seat = s.currentSeat;
    const len = L.actLen[id]!;
    if (len === 0) continue;
    const intents = decodeIntents(L.actions, L.actOff[id]!, len);
    for (const it of intents) {
      const r = applyIntent(s, { actor: { kind: 'PLAYER', seat }, intent: it });
      if (r.ok) s = r.state;
    }
  }
  return s;
}

function pearson(xs: Float64Array, ys: Float64Array, m: number): number {
  if (m < 3) return NaN;
  let sx = 0, sy = 0;
  for (let i = 0; i < m; i++) { sx += xs[i]!; sy += ys[i]!; }
  const mx = sx / m, my = sy / m;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < m; i++) {
    const dx = xs[i]! - mx, dy = ys[i]! - my;
    sxy += dx * dy; sxx += dx * dx; syy += dy * dy;
  }
  const den = Math.sqrt(sxx * syy);
  return den === 0 ? NaN : sxy / den;
}

function ranks(xs: Float64Array, m: number): Float64Array {
  const idx = Array.from({ length: m }, (_, i) => i).sort((a, b) => xs[a]! - xs[b]!);
  const r = new Float64Array(m);
  let i = 0;
  while (i < m) {
    let j = i;
    while (j + 1 < m && xs[idx[j + 1]!]! === xs[idx[i]!]!) j++;
    const avg = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) r[idx[k]!] = avg;
    i = j + 1;
  }
  return r;
}

async function main(): Promise<void> {
  const t0 = Date.now();
  console.log(`[load] ${runDir}`);
  const L = load(runDir);
  const { n, e } = L;
  console.log(`[load] nodes=${n.toLocaleString()} edges=${e.toLocaleString()}`);

  const { labels, lstate, lsrc, flags } = await loadLabels(runDir, n);
  console.log(`[load] events replayed in ${((Date.now() - t0) / 1000).toFixed(1)}s`);

  const isJudged = (u: number): boolean => {
    const s = lsrc[u]!;
    return labels[u] !== LABEL_NONE && (s === LSRC_TERMINAL || s === LSRC_HUMAN || s === LSRC_SCORE);
  };
  const isAbandoned = (u: number): boolean => (flags[u]! & FLAG_ABANDONED) !== 0;
  const isLeaf = (u: number): boolean => isJudged(u) || isAbandoned(u) || L.outHead[u]! < 0;

  // ---------- 结构统计 ----------
  const degHist = new Map<string, number>();
  let maxDeg = 0, branchNodes = 0;
  for (let u = 0; u < n; u++) {
    let d = 0;
    for (let x = L.outHead[u]!; x >= 0; x = L.outNext[x]!) d++;
    if (d > maxDeg) maxDeg = d;
    if (d > 1) branchNodes++;
    const key = d === 0 ? '0' : d === 1 ? '1' : d === 2 ? '2' : d <= 5 ? '3-5' : d <= 20 ? '6-20' : d <= 100 ? '21-100' : d <= 1000 ? '101-1000' : '>1000';
    degHist.set(key, (degHist.get(key) ?? 0) + 1);
  }

  // ---------- 迭代后序（children before parents）+ 环检测 ----------
  const vis = new Uint8Array(n);
  const order = new Int32Array(n);
  const stackN = new Int32Array(n);
  const stackE = new Int32Array(n);
  let orderLen = 0, cycles = 0;
  for (let start = 0; start < n; start++) {
    if (vis[start] !== 0) continue;
    let sp = 0;
    stackN[0] = start;
    stackE[0] = L.outHead[start]!;
    vis[start] = 1;
    while (sp >= 0) {
      const u = stackN[sp]!;
      if (isLeaf(u)) {
        vis[u] = 2;
        order[orderLen++] = u;
        sp--;
        continue;
      }
      let edge = stackE[sp]!;
      let pushed = false;
      while (edge >= 0) {
        const c = L.edgeChild[edge]!;
        const cs = vis[c]!;
        edge = L.outNext[edge]!;
        if (cs === 1) { cycles++; continue; }
        if (cs === 0) {
          stackE[sp] = edge;
          sp++;
          stackN[sp] = c;
          stackE[sp] = L.outHead[c]!;
          vis[c] = 1;
          pushed = true;
          break;
        }
      }
      if (!pushed) {
        vis[u] = 2;
        order[orderLen++] = u;
        sp--;
      }
    }
  }
  console.log(`[dag] post-order=${orderLen.toLocaleString()} cycles(back-edges)=${cycles}`);

  // ---------- dist: 到最近被判叶子的拍数 ----------
  const INF = 1 << 20;
  const dist = new Int32Array(n).fill(INF);
  for (let k = 0; k < orderLen; k++) {
    const u = order[k]!;
    if (isLeaf(u)) { dist[u] = 0; continue; }
    let best = INF;
    for (let x = L.outHead[u]!; x >= 0; x = L.outNext[x]!) {
      const c = L.edgeChild[x]!;
      if (dist[c]! < best) best = dist[c]!;
    }
    if (best < INF) dist[u] = best + 1;
  }

  // ---------- 各 γ 的 negamax ----------
  const results: any[] = [];
  const Ws = new Map<number, Float32Array>();
  for (const gamma of GAMMAS) {
    const W = new Float32Array(n);
    for (let k = 0; k < orderLen; k++) {
      const u = order[k]!;
      if (isLeaf(u)) { W[u] = isJudged(u) ? (labels[u] === LABEL_GOOD ? 1 : -1) : 0; continue; }
      let best = -2;
      for (let x = L.outHead[u]!; x >= 0; x = L.outNext[x]!) {
        const v = W[L.edgeChild[x]!]!;
        if (v > best) best = v;
      }
      W[u] = best <= -2 ? 0 : -gamma * best;
    }
    Ws.set(gamma, W);

    let pos = 0, neg = 0, zero = 0, undef = 0;
    let sum = 0, sum2 = 0;
    const bins = new Array(20).fill(0);
    for (let u = 0; u < n; u++) {
      const w = W[u]!;
      if (dist[u]! >= INF) { undef++; if (w === 0) zero++; continue; }
      if (w > 1e-6) pos++;
      else if (w < -1e-6) neg++;
      else zero++;
      sum += w; sum2 += w * w;
      const b = Math.min(19, Math.max(0, Math.floor((w + 1) * 10)));
      bins[b]!++;
    }
    results.push({
      gamma,
      pos, neg, zero, undef,
      mean: sum / n,
      std: Math.sqrt(Math.max(0, sum2 / n - (sum / n) ** 2)),
      bins,
    });
    console.log(`[nega] γ=${gamma}  +≈${pos}  -≈${neg}  0=${zero}  unreachable-to-leaf=${undef}`);
  }

  // ---------- 与已有假设标签的一致性 ----------
  const agreeStats: Record<string, { n: number; agree: number }> = {};
  for (const key of ['hyp-deg1', 'hyp-deg>1', 'conf-prop']) agreeStats[key] = { n: 0, agree: 0 };
  const W09 = Ws.get(0.9)!;
  for (let u = 0; u < n; u++) {
    if (labels[u] === LABEL_NONE) continue;
    const labSign = labels[u] === LABEL_GOOD ? 1 : -1;
    const w = W09[u]!;
    if (Math.abs(w) < 1e-6) continue;
    const sgn = w > 0 ? 1 : -1;
    let key: string | null = null;
    if (lstate[u] === 1) {
      let d = 0;
      for (let x = L.outHead[u]!; x >= 0; x = L.outNext[x]!) d++;
      key = d > 1 ? 'hyp-deg>1' : 'hyp-deg1';
    } else if (lsrc[u] === 3) {
      key = 'conf-prop';
    }
    if (!key) continue;
    agreeStats[key]!.n++;
    if (sgn === labSign) agreeStats[key]!.agree++;
  }

  // ---------- 抽样：与 h 的相关性 ----------
  const cand: number[] = [];
  for (let u = 0; u < n; u++) {
    if (!isLeaf(u) && dist[u]! < INF && Math.abs(W09[u]!) > 1e-6) cand.push(u);
  }
  let seed = 123456789;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const picked: number[] = [];
  const want = Math.min(sampleN, cand.length);
  for (let i = 0; i < want; i++) {
    const j = i + Math.floor(rnd() * (cand.length - i));
    const t = cand[i]!; cand[i] = cand[j]!; cand[j] = t;
    picked.push(cand[i]!);
  }
  console.log(`[h] 抽样 ${picked.length} 个内部节点重建状态…`);

  const wArr: number[] = [], hArr: number[] = [], dArr: number[] = [];
  let fail = 0;
  for (const u of picked) {
    try {
      const st = stateAt(u, L);
      const h = heuristicScore(st, perspectiveOf(st));
      wArr.push(W09[u]!);
      hArr.push(h);
      dArr.push(dist[u]!);
    } catch {
      fail++;
    }
  }
  const m = wArr.length;
  const wv = Float64Array.from(wArr);
  const hv = Float64Array.from(hArr);
  const pear = pearson(wv, hv, m);
  const spear = pearson(ranks(wv, m), ranks(hv, m), m);
  let signAgree = 0, signN = 0;
  for (let i = 0; i < m; i++) {
    if (Math.abs(wv[i]!) < 1e-6 || Math.abs(hv[i]!) < 1e-6) continue;
    signN++;
    if ((wv[i]! > 0) === (hv[i]! > 0)) signAgree++;
  }
  console.log(`[h] n=${m} fail=${fail}  pearson=${pear.toFixed(4)}  spearman=${spear.toFixed(4)}  sign-agree=${(signAgree / Math.max(1, signN) * 100).toFixed(1)}%`);

  // 按到叶子的距离分层
  const buckets: Array<[string, number, number]> = [['d=1', 1, 1], ['d=2', 2, 2], ['d=3-4', 3, 4], ['d=5-7', 5, 7], ['d>=8', 8, 1e9]];
  const strata: any[] = [];
  for (const [name, lo, hi] of buckets) {
    const xs: number[] = [], ys: number[] = [];
    for (let i = 0; i < m; i++) if (dArr[i]! >= lo && dArr[i]! <= hi) { xs.push(wv[i]!); ys.push(hv[i]!); }
    if (xs.length < 50) { strata.push({ name, n: xs.length, pearson: null }); continue; }
    const p = pearson(Float64Array.from(xs), Float64Array.from(ys), xs.length);
    strata.push({ name, n: xs.length, pearson: Number(p.toFixed(4)) });
    console.log(`[h]   ${name.padEnd(6)} n=${String(xs.length).padStart(6)}  pearson=${p.toFixed(4)}`);
  }

  // ---------- 输出 ----------
  let judgedLeaves = 0, abandonedLeaves = 0;
  for (let u = 0; u < n; u++) {
    if (isJudged(u)) judgedLeaves++;
    if (isAbandoned(u)) abandonedLeaves++;
  }
  const summary = {
    run: path.basename(runDir),
    nodes: n,
    edges: e,
    cycles,
    branchNodes,
    degreeHist: Object.fromEntries([...degHist.entries()].sort()),
    maxDeg,
    judgedLeaves,
    abandonedLeaves,
    gammas: results,
    labelAgreement: agreeStats,
    hCorrelation: { n: m, sampleFail: fail, pearson: pear, spearman: spear, signAgree: signN ? signAgree / signN : null, strata },
  };
  if (jsonOut) {
    fs.writeFileSync(jsonOut, JSON.stringify(summary, null, 2));
    console.log(`[out] ${jsonOut}`);
  }
  console.log(`[done] ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  console.log(JSON.stringify({ degreeHist: summary.degreeHist, branchNodes, maxDeg, cycles, gammas: results.map((r) => ({ gamma: r.gamma, pos: r.pos, neg: r.neg, zero: r.zero, std: Number(r.std.toFixed(3)) })), labelAgreement: agreeStats, hCorrelation: { ...summary.hCorrelation, strata } }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
