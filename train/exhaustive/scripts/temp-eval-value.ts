// 临时：用 exhaustive 枚举图的回合边界局面做「value 头打分准确性」外部校验。
// 标签 = negamax 传播出的 W（mover 视角，γ=0.9）；只评估局面，不做计划归因。
// 用法: npx tsx train/exhaustive/scripts/temp-eval-value.ts <runDir> <model.onnx> [samples] [minAbsW]
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { applyIntent } from '@dl/shared';
import type { GameState } from '@dl/shared';
import { decodeIntents } from '../lib/codec.js';
import { perspectiveOf } from '../lib/identity.js';
import { stateFeatures } from '../../action-planner/lib/teacher.js';
import { OnnxActionPolicy } from '../../action-planner/lib/onnx-policy.js';

const NODE_BYTES = 24;
const EDGE_BYTES = 24;
const LABEL_GOOD = 1;
const LSTATE_CONFIRMED = 2;
const LSRC_TERMINAL = 1;
const LSRC_HUMAN = 2;
const LSRC_PROP = 3;
const LSRC_SCORE = 5;
const FLAG_ABANDONED = 8;
const GAMMA = 0.9;

const runDir = process.argv[2];
const modelFile = process.argv[3];
const samples = Number(process.argv[4] ?? 4000);
const minAbsW = Number(process.argv[5] ?? 0.05);
// mover：标签视角（上一手行动方）；current：当前行动方（与 value 头训练分布一致，目标取 -W）
const perspective = (process.argv[6] ?? 'mover') as 'mover' | 'current';
if (!runDir || !modelFile) throw new Error('usage: tsx temp-eval-value.ts <runDir> <model.onnx> [samples] [minAbsW]');

interface Layers {
  n: number;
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
  return { n, turns, parent, actOff, actLen, edgeChild, outHead, outNext, actions, meta };
}

async function loadLabels(dir: string, n: number) {
  const labels = new Uint8Array(n);
  const lstate = new Uint8Array(n);
  const lsrc = new Uint8Array(n);
  const flags = new Uint8Array(n);
  const rl = readline.createInterface({ input: fs.createReadStream(path.join(dir, 'events.jsonl'), { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line) continue;
    if (line.includes('"k":"label"')) {
      const ev = JSON.parse(line) as { node: number; v: 1 | 2; st: 1 | 2; src: number };
      const node = ev.node;
      if (node < 0 || node >= n) continue;
      const cur = labels[node]!;
      if (cur !== 0) {
        const curRank = lstate[node]! * 10 + (cur === 2 ? 2 : 1);
        const newRank = ev.st * 10 + (ev.v === 2 ? 2 : 1);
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
    const len = L.actLen[id]!;
    if (len === 0) continue;
    const intents = decodeIntents(L.actions, L.actOff[id]!, len);
    const seat = s.currentSeat;
    for (const it of intents) {
      const r = applyIntent(s, { actor: { kind: 'PLAYER', seat }, intent: it });
      if (r.ok) s = r.state;
    }
  }
  return s;
}

function pearson(xs: number[], ys: number[]): number {
  const m = xs.length;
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

function ranks(xs: number[]): number[] {
  const idx = xs.map((_, i) => i).sort((a, b) => xs[a]! - xs[b]!);
  const r = new Array<number>(xs.length);
  let i = 0;
  while (i < xs.length) {
    let j = i;
    while (j + 1 < xs.length && xs[idx[j + 1]!]! === xs[idx[i]!]!) j++;
    const avg = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) r[idx[k]!] = avg;
    i = j + 1;
  }
  return r;
}

async function main(): Promise<void> {
  const t0 = Date.now();
  const L = load(runDir);
  console.log(`[load] ${runDir} nodes=${L.n.toLocaleString()}`);
  const { labels, lstate, lsrc, flags } = await loadLabels(runDir, L.n);
  console.log(`[load] events replayed in ${((Date.now() - t0) / 1000).toFixed(1)}s`);

  const isJudged = (u: number): boolean => {
    const s = lsrc[u]!;
    return labels[u] !== 0 && (s === LSRC_TERMINAL || s === LSRC_HUMAN || s === LSRC_SCORE);
  };
  const isAbandoned = (u: number): boolean => (flags[u]! & FLAG_ABANDONED) !== 0;
  const isLeaf = (u: number): boolean => isJudged(u) || isAbandoned(u) || L.outHead[u]! < 0;

  // post-order + W (same convention as negamax-probe)
  const vis = new Uint8Array(L.n);
  const order = new Int32Array(L.n);
  const stackN = new Int32Array(L.n);
  const stackE = new Int32Array(L.n);
  let orderLen = 0;
  for (let start = 0; start < L.n; start++) {
    if (vis[start] !== 0) continue;
    let sp = 0;
    stackN[0] = start;
    stackE[0] = L.outHead[start]!;
    vis[start] = 1;
    while (sp >= 0) {
      const u = stackN[sp]!;
      if (isLeaf(u)) { vis[u] = 2; order[orderLen++] = u; sp--; continue; }
      let edge = stackE[sp]!;
      let pushed = false;
      while (edge >= 0) {
        const c = L.edgeChild[edge]!;
        const cs = vis[c]!;
        edge = L.outNext[edge]!;
        if (cs === 1) continue;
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
      if (!pushed) { vis[u] = 2; order[orderLen++] = u; sp--; }
    }
  }
  const W = new Float32Array(L.n);
  for (let k = 0; k < orderLen; k++) {
    const u = order[k]!;
    if (isLeaf(u)) { W[u] = isJudged(u) ? (labels[u] === LABEL_GOOD ? 1 : -1) : 0; continue; }
    let best = -2;
    for (let x = L.outHead[u]!; x >= 0; x = L.outNext[x]!) {
      const v = W[L.edgeChild[x]!]!;
      if (v > best) best = v;
    }
    W[u] = best <= -2 ? 0 : -GAMMA * best;
  }

  // reservoir sample over nodes with a usable W
  let seed = 20261129;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const picked: number[] = [];
  let universe = 0;
  for (let u = 0; u < L.n; u++) {
    if (Math.abs(W[u]!) < minAbsW || isAbandoned(u)) continue;
    universe++;
    if (picked.length < samples) picked.push(u);
    else {
      const j = Math.floor(rnd() * universe);
      if (j < samples) picked[j] = u;
    }
  }
  console.log(`[sample] universe=${universe.toLocaleString()} picked=${picked.length}`);

  // reconstruct states + perspective seat
  const records: Array<{ node: number; state: GameState; seat: number; w: number; target: number; turn: number; src: number; lstate: number; material: number }> = [];
  let fail = 0;
  for (const u of picked) {
    try {
      const state = stateAt(u, L);
      const moverSeat = perspectiveOf(state);
      const seat = perspective === 'mover' ? moverSeat : state.currentSeat;
      // mover 视角：W 直接是目标；current 视角：目标 = -W（非终局），终局时 W 已属 currentSeat
      const target = perspective === 'mover' ? W[u]!
        : state.finished ? W[u]! : -W[u]!;
      const f = stateFeatures(state, seat);
      const material = f[6]! - f[12]!;
      records.push({ node: u, state, seat, w: W[u]!, target, turn: L.turns[u]!, src: lsrc[u]!, lstate: lstate[u]!, material });
    } catch { fail++; }
  }
  console.log(`[replay] ok=${records.length} fail=${fail}`);

  const policy = await OnnxActionPolicy.load(modelFile);
  const predictions = new Array<number>(records.length).fill(0);
  for (const seat of [1, 2]) {
    const idx = records.map((r, i) => (r.seat === seat ? i : -1)).filter((i) => i >= 0);
    if (idx.length === 0) continue;
    const values = await policy.values(idx.map((i) => records[i]!.state), seat);
    idx.forEach((i, k) => { predictions[i] = values[k] ?? 0; });
  }

  const w = records.map((r) => r.target);
  const pred = predictions;
  const material = records.map((r) => r.material);
  const acc = (p: number[], sel?: (i: number) => boolean): { n: number; acc: number } => {
    let hit = 0, n = 0;
    for (let i = 0; i < p.length; i++) {
      if (sel && !sel(i)) continue;
      n++;
      if (Math.sign(p[i]!) === Math.sign(w[i]!)) hit++;
    }
    return { n, acc: n ? hit / n : NaN };
  };
  const strong = (i: number) => Math.abs(w[i]!) >= 0.5;
  const turnBucket = (i: number): string => {
    const t = records[i]!.turn;
    return t <= 4 ? '1-4' : t <= 8 ? '5-8' : t <= 12 ? '9-12' : '13+';
  };

  const buckets = new Map<string, { n: number; hit: number; mhit: number }>();
  for (let i = 0; i < records.length; i++) {
    const key = turnBucket(i);
    const b = buckets.get(key) ?? { n: 0, hit: 0, mhit: 0 };
    b.n++;
    if (Math.sign(pred[i]!) === Math.sign(w[i]!)) b.hit++;
    if (Math.sign(material[i]!) === Math.sign(w[i]!)) b.mhit++;
    buckets.set(key, b);
  }
  const bySource: Record<string, { n: number; acc: number }> = {};
  for (const src of [LSRC_TERMINAL, LSRC_PROP, LSRC_SCORE]) {
    bySource[`src${src}`] = acc(pred, (i) => records[i]!.src === src);
  }
  bySource.hypothesis = acc(pred, (i) => records[i]!.lstate === 1 && records[i]!.src !== 0);
  bySource.confirmed = acc(pred, (i) => records[i]!.lstate === LSTATE_CONFIRMED);

  const summary = {
    run: path.basename(runDir),
    model: path.basename(modelFile),
    perspective,
    samples: records.length,
    universe,
    minAbsW,
    valueSignAcc: acc(pred).acc,
    valueSignAccStrong: acc(pred, strong).acc,
    materialSignAcc: acc(material).acc,
    materialSignAccStrong: acc(material, strong).acc,
    pearson: pearson(pred, w),
    spearman: pearson(ranks(pred), ranks(w)),
    meanPrediction: pred.reduce((a, b) => a + b, 0) / Math.max(1, pred.length),
    meanW: w.reduce((a, b) => a + b, 0) / Math.max(1, w.length),
    byTurn: Object.fromEntries([...buckets.entries()].map(([k, v]) => [k, { n: v.n, valueAcc: v.hit / v.n, materialAcc: v.mhit / v.n }])),
    bySource,
  };
  console.log(JSON.stringify(summary, null, 2));
  console.log(`[done] ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}

main().catch((err) => { console.error(err); process.exit(1); });
