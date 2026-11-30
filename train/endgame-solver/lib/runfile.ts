// runfile.ts — 只读加载枚举 run 的节点并重建成 GameState
//
// 与 exhaustive/scripts/trace.ts 的 RunFiles 同构，但不重放 events.jsonl（标注/工作项与残局判定无关），
// 只读 meta.json / nodes.bin / edges.bin / actions.bin，内存占用显著更低。
import fs from 'node:fs';
import path from 'node:path';
import { applyIntent } from '@dl/shared';
import type { GameState, PlayerIntent } from '@dl/shared';
import { decodeIntents } from '../../exhaustive/lib/codec.js';

const NODE_BYTES = 24;
const EDGE_BYTES = 24;

export interface RunFileMeta {
  v?: number;
  run?: string;
  rootId: number;
  rootState: GameState;
  identity?: { v?: number; pointsMax?: number };
  map?: { path?: string; sha256?: string; rows?: number; columns?: number; seats?: number[] };
  search?: Record<string, unknown>;
  [key: string]: unknown;
}

export class RunFile {
  readonly dir: string;
  readonly meta: RunFileMeta;
  private readonly nodes: Buffer;
  private readonly edges: Buffer;
  private readonly actions: Buffer;
  private readonly turns: Uint16Array;
  private readonly parent: Int32Array;
  private readonly actOff: Uint32Array;
  private readonly actLen: Uint16Array;
  private readonly stateCache = new Map<number, GameState>();

  constructor(dir: string) {
    this.dir = path.resolve(dir);
    this.meta = JSON.parse(fs.readFileSync(path.join(this.dir, 'meta.json'), 'utf8')) as RunFileMeta;
    this.nodes = fs.readFileSync(path.join(this.dir, 'nodes.bin'));
    this.edges = fs.readFileSync(path.join(this.dir, 'edges.bin'));
    this.actions = fs.readFileSync(path.join(this.dir, 'actions.bin'));

    const n = Math.floor(this.nodes.length / NODE_BYTES);
    this.turns = new Uint16Array(n);
    for (let i = 0; i < n; i++) this.turns[i] = this.nodes.readUInt16LE(i * NODE_BYTES + 16);

    this.parent = new Int32Array(n).fill(-1);
    this.actOff = new Uint32Array(n);
    this.actLen = new Uint16Array(n);
    const e = Math.floor(this.edges.length / EDGE_BYTES);
    for (let i = 0; i < e; i++) {
      const o = i * EDGE_BYTES;
      const parent = this.edges.readUInt32LE(o);
      const child = this.edges.readUInt32LE(o + 8);
      if (child >= n || this.parent[child]! >= 0) continue;
      this.parent[child] = parent;
      this.actOff[child] = this.edges.readUInt32LE(o + 16);
      this.actLen[child] = this.edges.readUInt16LE(o + 20);
    }
  }

  get nodeCount(): number {
    return this.turns.length;
  }

  turnOf(node: number): number {
    return node >= 0 && node < this.turns.length ? this.turns[node]! : 0xffff;
  }

  chainTo(node: number): number[] {
    if (node < 0 || node >= this.nodeCount) throw new Error(`节点编号越界：${node}`);
    const out: number[] = [];
    let cur = node;
    for (let guard = 0; guard < 100_000; guard++) {
      out.push(cur);
      if (cur === this.meta.rootId) return out.reverse();
      const p = this.parent[cur]!;
      if (p < 0) throw new Error(`节点 ${node} 无法回溯到根（在 ${cur} 处断链）`);
      cur = p;
    }
    throw new Error(`节点 ${node} 回溯链过长`);
  }

  intentsOf(node: number): PlayerIntent[] {
    const len = this.actLen[node]!;
    if (len === 0) return [];
    return decodeIntents(this.actions, this.actOff[node]!, len);
  }

  /** 从根重放至该节点；结果会缓存（小上限，供抽样批量使用） */
  stateOf(node: number): GameState {
    if (node === this.meta.rootId) return this.meta.rootState;
    const hit = this.stateCache.get(node);
    if (hit) return hit;

    const chain = this.chainTo(node);
    let state: GameState = this.meta.rootState;
    for (let i = 1; i < chain.length; i++) {
      const id = chain[i]!;
      const seat = state.currentSeat;
      for (const intent of this.intentsOf(id)) {
        const r = applyIntent(state, { actor: { kind: 'PLAYER', seat }, intent });
        if (r.ok) state = r.state;
      }
    }

    if (this.stateCache.size >= 512) this.stateCache.clear();
    this.stateCache.set(node, state);
    return state;
  }
}
