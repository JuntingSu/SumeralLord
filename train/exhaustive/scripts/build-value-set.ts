// build-value-set.ts — 从 exhaustive 枚举图抽样，构建固定 value 回归集（自己视角）。
//
// 采样：节点需有 |W| >= minAbsW、未放弃、且重建后是「未终局 + 轮到自己」的 ACTION 回合边界。
// 标签：target = -W（W 是 mover/上一手视角，这里翻成当前行动方视角）。
// 用法: npx tsx train/exhaustive/scripts/build-value-set.ts <runDir> <perRun> <out.jsonl> [--append]
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { applyIntent } from '@dl/shared';
import type { GameState } from '@dl/shared';
import { decodeIntents } from '../lib/codec.js';
import { stateFeatures } from '../../action-planner/lib/teacher.js';

const NODE_BYTES = 24;
const EDGE_BYTES = 24;
const LABEL_GOOD = 1;
const LSRC_TERMINAL = 1;
const LSRC_HUMAN = 2;
const LSRC_SCORE = 5;
const FLAG_ABANDONED = 8;
const GAMMA = 0.9;

const runDir = process.argv[2];
const perRun = Number(process.argv[3] ?? 5000);
const outFile = process.argv[4];
const append = process.argv.includes('--append');
if (!runDir || !outFile) throw new Error('usage: build-value-set.ts <runDir> <perRun> <out.jsonl> [--append]');

const meta = JSON.parse(fs.readFileSync(path.join(runDir, 'meta.json'), 'utf8'));
const nodes = fs.readFileSync(path.join(runDir, 'nodes.bin'));
const edges = fs.readFileSync(path.join(runDir, 'edges.bin'));
const actions = fs.readFileSync(path.join(runDir, 'actions.bin'));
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

const labels = new Uint8Array(n);
const lstate = new Uint8Array(n);
const lsrc = new Uint8Array(n);
const flags = new Uint8Array(n);
const rl = readline.createInterface({ input: fs.createReadStream(path.join(runDir, 'events.jsonl'), { encoding: 'utf8' }), crlfDelay: Infinity });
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

const isJudged = (u: number): boolean => {
  const s = lsrc[u]!;
  return labels[u] !== 0 && (s === LSRC_TERMINAL || s === LSRC_HUMAN || s === LSRC_SCORE);
};
const isAbandoned = (u: number): boolean => (flags[u]! & FLAG_ABANDONED) !== 0;
const isLeaf = (u: number): boolean => isJudged(u) || isAbandoned(u) || outHead[u]! < 0;

const vis = new Uint8Array(n);
const order = new Int32Array(n);
const stackN = new Int32Array(n);
const stackE = new Int32Array(n);
let orderLen = 0;
for (let start = 0; start < n; start++) {
  if (vis[start] !== 0) continue;
  let sp = 0;
  stackN[0] = start;
  stackE[0] = outHead[start]!;
  vis[start] = 1;
  while (sp >= 0) {
    const u = stackN[sp]!;
    if (isLeaf(u)) { vis[u] = 2; order[orderLen++] = u; sp--; continue; }
    let edge = stackE[sp]!;
    let pushed = false;
    while (edge >= 0) {
      const c = edgeChild[edge]!;
      const cs = vis[c]!;
      edge = outNext[edge]!;
      if (cs === 1) continue;
      if (cs === 0) {
        stackE[sp] = edge;
        sp++;
        stackN[sp] = c;
        stackE[sp] = outHead[c]!;
        vis[c] = 1;
        pushed = true;
        break;
      }
    }
    if (!pushed) { vis[u] = 2; order[orderLen++] = u; sp--; }
  }
}
const W = new Float32Array(n);
for (let k = 0; k < orderLen; k++) {
  const u = order[k]!;
  if (isLeaf(u)) { W[u] = isJudged(u) ? (labels[u] === LABEL_GOOD ? 1 : -1) : 0; continue; }
  let best = -2;
  for (let x = outHead[u]!; x >= 0; x = outNext[x]!) {
    const v = W[edgeChild[x]!]!;
    if (v > best) best = v;
  }
  W[u] = best <= -2 ? 0 : -GAMMA * best;
}

function stateAt(node: number): GameState {
  const chain: number[] = [];
  let cur = node;
  while (cur !== meta.rootId) {
    const p = parent[cur]!;
    if (p < 0) throw new Error(`node ${cur} 无法回溯到根`);
    chain.push(cur);
    cur = p;
    if (chain.length > 10000) throw new Error('回溯链过长');
  }
  let s: GameState = meta.rootState;
  for (let i = chain.length - 1; i >= 0; i--) {
    const id = chain[i]!;
    const len = actLen[id]!;
    if (len === 0) continue;
    const intents = decodeIntents(actions, actOff[id]!, len);
    const seat = s.currentSeat;
    for (const it of intents) {
      const r = applyIntent(s, { actor: { kind: 'PLAYER', seat }, intent: it });
      if (r.ok) s = r.state;
    }
  }
  return s;
}

// Reservoir sampling over eligible nodes.
let seed = 20261129;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const picked: number[] = [];
let universe = 0;
for (let u = 0; u < n; u++) {
  if (Math.abs(W[u]!) < 0.05 || isAbandoned(u)) continue;
  universe++;
  if (picked.length < perRun) picked.push(u);
  else {
    const j = Math.floor(rnd() * universe);
    if (j < perRun) picked[j] = u;
  }
}

const lines: string[] = [];
let wrote = 0, skippedFinished = 0, skippedPhase = 0, replayFail = 0;
for (const u of picked) {
  let state: GameState;
  try { state = stateAt(u); } catch { replayFail++; continue; }
  if (state.finished) { skippedFinished++; continue; }
  if (state.phase !== 'ACTION') { skippedPhase++; continue; }
  const seat = state.currentSeat;
  const features = stateFeatures(state, seat);
  lines.push(JSON.stringify({
    run: path.basename(runDir),
    node: u,
    turn: turns[u],
    seat,
    src: lsrc[u],
    lstate: lstate[u],
    wMover: Number(W[u]!.toFixed(4)),
    target: Number((-W[u]!).toFixed(4)),
    material: Number((features[6]! - features[12]!).toFixed(4)),
    features: features.map((v) => Number(v.toFixed(6))),
  }));
  wrote++;
}

if (!append && fs.existsSync(outFile)) fs.rmSync(outFile);
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.appendFileSync(outFile, lines.length > 0 ? `${lines.join('\n')}\n` : '');
console.log(JSON.stringify({
  run: path.basename(runDir), nodes: n, universe, picked: picked.length, wrote,
  skippedFinished, skippedPhase, replayFail, outFile,
}));
