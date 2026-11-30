// 临时：抽样验证枚举图的"重放状态 ↔ 存储身份哈希"一致性（用当前 @dl/shared reducer）。
// 用法: npx tsx train/exhaustive/scripts/temp-verify-identity.ts <runDir> [samples]
import fs from 'node:fs';
import path from 'node:path';
import { applyIntent } from '@dl/shared';
import type { GameState } from '@dl/shared';
import { decodeIntents } from '../lib/codec.js';
import { hashKey, hashState } from '../lib/identity.js';

const NODE_BYTES = 24;
const EDGE_BYTES = 24;
const runDir = process.argv[2];
const samples = Number(process.argv[3] ?? 300);
if (!runDir) throw new Error('usage: tsx temp-verify-identity.ts <runDir> [samples]');

const meta = JSON.parse(fs.readFileSync(path.join(runDir, 'meta.json'), 'utf8'));
const nodes = fs.readFileSync(path.join(runDir, 'nodes.bin'));
const edges = fs.readFileSync(path.join(runDir, 'edges.bin'));
const actions = fs.readFileSync(path.join(runDir, 'actions.bin'));
const n = Math.floor(nodes.length / NODE_BYTES);
const e = Math.floor(edges.length / EDGE_BYTES);

const parent = new Int32Array(n).fill(-1);
const actOff = new Uint32Array(n);
const actLen = new Uint16Array(n);
for (let i = 0; i < e; i++) {
  const o = i * EDGE_BYTES;
  const p = edges.readUInt32LE(o);
  const c = edges.readUInt32LE(o + 8);
  if (c < n && parent[c]! < 0) {
    parent[c] = p;
    actOff[c] = edges.readUInt32LE(o + 16);
    actLen[c] = edges.readUInt16LE(o + 20);
  }
}

function stateAt(id: number): GameState {
  const chain: number[] = [];
  let cur = id;
  while (cur !== meta.rootId) {
    const p = parent[cur]!;
    if (p < 0) throw new Error(`node ${cur} 无法回溯到根`);
    chain.push(cur);
    cur = p;
    if (chain.length > 10000) throw new Error('回溯链过长');
  }
  let s: GameState = meta.rootState;
  for (let i = chain.length - 1; i >= 0; i--) {
    const node = chain[i]!;
    const len = actLen[node]!;
    if (len === 0) continue;
    const intents = decodeIntents(actions, actOff[node]!, len);
    const seat = s.currentSeat;
    for (const it of intents) {
      const r = applyIntent(s, { actor: { kind: 'PLAYER', seat }, intent: it });
      if (r.ok) s = r.state;
    }
  }
  return s;
}

let seed = 987654321;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
let checked = 0, ok = 0, replayFail = 0;
for (let k = 0; k < samples; k++) {
  const id = 1 + Math.floor(rnd() * (n - 1));
  let state: GameState;
  try { state = stateAt(id); } catch { replayFail++; continue; }
  const stored = hashKey([
    nodes.readUInt32LE(id * NODE_BYTES),
    nodes.readUInt32LE(id * NODE_BYTES + 4),
    nodes.readUInt32LE(id * NODE_BYTES + 8),
    nodes.readUInt32LE(id * NODE_BYTES + 12),
  ]);
  const actual = hashKey(hashState(state, meta.identity.pointsMax));
  checked++;
  if (stored === actual) ok++;
  else if (checked - ok <= 3) console.log('MISMATCH node', id, 'turn', state.turn, 'phase', state.phase, 'stored', stored, 'actual', actual);
}
console.log(JSON.stringify({ run: path.basename(runDir), nodes: n, edges: e, samples, checked, identityMatch: ok, mismatch: checked - ok, replayFail }));
