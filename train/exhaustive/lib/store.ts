// store.ts — 运行目录的持久化与内存图（设计文档 §7）
// 文件：meta.json / nodes.bin / edges.bin / actions.bin / events.jsonl
// nodes.bin / edges.bin / actions.bin 只追加；可变状态（标签/工作项/请求）全部走 events.jsonl，加载时重放。
import fs from 'node:fs';
import path from 'node:path';
import type { GameState, PlayerIntent } from '@dl/shared';
import { applyIntent } from '@dl/shared';
import { INTENT_BYTES, decodeIntents, encodeIntents } from './codec.js';
import { GrowBuffer } from './growbuf.js';
import { HashIntern } from './intern.js';
import { hashKey, hashState, type Hash128 } from './identity.js';
import type { Params } from './params.js';

export const NODE_BYTES = 24;
export const EDGE_BYTES = 24;

export const FLAG_SEEN = 1;
export const FLAG_EXPANDED = 2;
export const FLAG_RESOLVED = 4;
export const FLAG_ABANDONED = 8;
export const FLAG_REQUESTED = 16;
/** 「占优走法表」已补全（避免重启后重复补） */
export const FLAG_WIN_EXPANDED = 32;

export const LABEL_NONE = 0;
export const LABEL_GOOD = 1;
export const LABEL_BAD = 2;

export const LSTATE_NONE = 0;
export const LSTATE_HYPOTHESIS = 1;
export const LSTATE_CONFIRMED = 2;

export const LSRC_NONE = 0;
export const LSRC_TERMINAL = 1;
export const LSRC_HUMAN = 2;
export const LSRC_PROP = 3;
export const LSRC_DOOM = 4;
/** 到达回合上限时由打分阈值直接判定（启发式，不是证明） */
export const LSRC_SCORE = 5;

export interface RunMeta {
  v: number;
  run: string;
  map: { path: string; sha256?: string; rows: number; columns: number; seats: number[] };
  engine: { rules: string };
  identity: { v: number; pointsMax: number; hash: string };
  score: { v: number; kind: string };
  search: Params;
  rootId: number;
  rootState: GameState;
}

export type Outcome = 'win' | 'loss' | 'decided' | 'limit';

export type Ev =
  | { k: 'label'; node: number; v: 1 | 2; st: 1 | 2; src: number; w?: unknown }
  | { k: 'human'; node: number; v: 1 | 2; by: string; at: string }
  | { k: 'unable'; node: number; by: string; at: string }
  | { k: 'work'; node: number; anchor: number; status: 'open' | 'done' | 'dropped'; batch: number; rounds?: number }
  | { k: 'req'; node: number; turn: number; state: string; at: string }
  | { k: 'close'; node: number; reason: string; at: string }
  | { k: 'win'; node: number; added: number; batch: number }
  | {
      k: 'line';
      id: string;
      from: number;
      cand: number;
      seed: number;
      end: number;
      outcome: Outcome;
      turn: number;
      draws: number;
      path: number[];
    };

export interface WorkItem {
  anchor: number;
  status: 'open' | 'done' | 'dropped';
  batch: number;
}

const splitU64 = (v: number): [number, number] => {
  const hi = Math.floor(v / 4294967296);
  return [v - hi * 4294967296, hi];
};
const joinU64 = (lo: number, hi: number): number => hi * 4294967296 + lo;

export class RunStore {
  readonly dir: string;
  readonly meta: RunMeta;

  // 节点（id = 下标）
  hashes: number[] = [];
  turns: number[] = [];
  batches: number[] = [];
  flags: number[] = [];
  labels: number[] = [];
  labelStates: number[] = [];
  labelSrcs: number[] = [];
  parentOf: number[] = [];
  actOff: number[] = [];
  actLen: number[] = [];

  // 边
  edgeParent: number[] = [];
  edgeChild: number[] = [];
  outHead: number[] = [];
  outNext: number[] = [];
  inHead: number[] = [];
  inNext: number[] = [];

  actions = new GrowBuffer();
  intern = new HashIntern();

  work = new Map<number, WorkItem>();
  requests = new Map<number, 'pending' | 'closed'>();
  /** 累计 line 事件数（重放时恢复），用于全局线数预算 */
  lineCount = 0;

  private nodesBuf: Buffer[] = [];
  private edgesBuf: Buffer[] = [];
  private eventsBuf: Buffer[] = [];
  private pendingBytes = 0;
  private actionsFlushed = 0;
  private stateCache = new Map<number, GameState>();

  private constructor(dir: string, meta: RunMeta) {
    this.dir = dir;
    this.meta = meta;
  }

  get nodeCount(): number {
    return this.turns.length;
  }
  get edgeCount(): number {
    return this.edgeChild.length;
  }

  // ---------- 创建 / 打开 ----------

  static create(dir: string, meta: RunMeta): RunStore {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 2));
    fs.writeFileSync(path.join(dir, 'nodes.bin'), Buffer.alloc(0));
    fs.writeFileSync(path.join(dir, 'edges.bin'), Buffer.alloc(0));
    fs.writeFileSync(path.join(dir, 'actions.bin'), Buffer.alloc(0));
    fs.writeFileSync(path.join(dir, 'events.jsonl'), Buffer.alloc(0));
    const store = new RunStore(dir, meta);
    const h = hashState(meta.rootState, meta.identity.pointsMax);
    store.appendNodeState(h, meta.rootState.turn, 0, -1);
    store.intern.set(h, meta.rootId);
    store.writeNodeRecord(h, meta.rootState.turn, 0);
    store.flush();
    return store;
  }

  static open(dir: string): RunStore {
    const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')) as RunMeta;
    const store = new RunStore(dir, meta);

    const nodeBuf = fs.readFileSync(path.join(dir, 'nodes.bin'));
    const edgeBuf = fs.readFileSync(path.join(dir, 'edges.bin'));
    const actBuf = fs.readFileSync(path.join(dir, 'actions.bin'));
    const nodeN = Math.floor(nodeBuf.length / NODE_BYTES);
    const edgeN = Math.floor(edgeBuf.length / EDGE_BYTES);
    if (nodeN === 0) throw new Error(`nodes.bin 为空：${dir}`);

    store.actions = GrowBuffer.from(actBuf);
    store.actionsFlushed = actBuf.length;

    for (let id = 0; id < nodeN; id++) {
      const o = id * NODE_BYTES;
      const h: Hash128 = [
        nodeBuf.readUInt32LE(o),
        nodeBuf.readUInt32LE(o + 4),
        nodeBuf.readUInt32LE(o + 8),
        nodeBuf.readUInt32LE(o + 12),
      ];
      store.appendNodeState(h, nodeBuf.readUInt16LE(o + 16), nodeBuf.readUInt32LE(o + 18), -1);
      store.intern.set(h, id);
    }

    for (let e = 0; e < edgeN; e++) {
      const o = e * EDGE_BYTES;
      const parent = joinU64(edgeBuf.readUInt32LE(o), edgeBuf.readUInt32LE(o + 4));
      const child = joinU64(edgeBuf.readUInt32LE(o + 8), edgeBuf.readUInt32LE(o + 12));
      store.pushEdge(parent, child, edgeBuf.readUInt32LE(o + 16), edgeBuf.readUInt16LE(o + 20));
    }

    // 事件日志按块流式重放：单个字符串有 512MB 上限（ERR_STRING_TOO_LONG），
    // 而 events.jsonl 在长跑中会远超这个尺寸。按 0x0A 切块，跨块残留的字节留到下一轮。
    let bad = 0;
    const applyLine = (line: string): void => {
      if (!line.trim()) return;
      try {
        store.applyEvent(JSON.parse(line) as Ev);
      } catch {
        // 崩溃/并发写可能留下半行或坏行：跳过，避免整库不可用（工作台/枚举器共用）
        bad++;
        if (bad === 1) console.warn(`[store] 跳过 events.jsonl 中的坏行（首个）：${line.slice(0, 80)}`);
      }
    };
    const evPath = path.join(dir, 'events.jsonl');
    if (fs.existsSync(evPath)) {
      const CHUNK = 8 << 20;
      const buf = Buffer.allocUnsafe(CHUNK);
      const fd = fs.openSync(evPath, 'r');
      let rest = Buffer.alloc(0);
      try {
        for (;;) {
          const n = fs.readSync(fd, buf, 0, CHUNK, null);
          if (n === 0) break;
          const piece = rest.length ? Buffer.concat([rest, buf.subarray(0, n)]) : buf.subarray(0, n);
          const lastNl = piece.lastIndexOf(0x0a);
          if (lastNl < 0) {
            rest = Buffer.from(piece); // 单行超过一个块：继续累积
            continue;
          }
          for (const line of piece.subarray(0, lastNl).toString('utf8').split('\n')) applyLine(line);
          rest = Buffer.from(piece.subarray(lastNl + 1));
        }
      } finally {
        fs.closeSync(fd);
      }
      if (rest.length) applyLine(rest.toString('utf8'));
    }
    return store;
  }

  // ---------- 节点 ----------

  hashOf(id: number): Hash128 {
    const o = id * 4;
    return [this.hashes[o]!, this.hashes[o + 1]!, this.hashes[o + 2]!, this.hashes[o + 3]!];
  }

  keyOf(id: number): string {
    return hashKey(this.hashOf(id));
  }

  /**
   * 按内容哈希取编号。
   * 注意：这里**不能**预设 parent/actOff/actLen —— 它们必须由随后的 addEdge 首次写入
   * （pushEdge 只在 parentOf < 0 时赋值）。若在这里就把 parentOf 设成父节点，
   * actOff/actLen 会永远停在 0，运行中的 stateOf 会把该节点重建回根局面。
   */
  internNode(hash: Hash128, turn: number, batch: number, _parent: number): number {
    const hit = this.intern.get(hash);
    if (hit >= 0) return hit;
    const id = this.nodeCount;
    this.intern.set(hash, id);
    this.appendNodeState(hash, turn, batch, -1);
    this.writeNodeRecord(hash, turn, batch);
    return id;
  }

  private appendNodeState(hash: Hash128, turn: number, batch: number, parent: number): void {
    this.hashes.push(hash[0], hash[1], hash[2], hash[3]);
    this.turns.push(turn);
    this.batches.push(batch);
    this.flags.push(FLAG_SEEN);
    this.labels.push(LABEL_NONE);
    this.labelStates.push(LSTATE_NONE);
    this.labelSrcs.push(LSRC_NONE);
    this.parentOf.push(parent);
    this.actOff.push(0);
    this.actLen.push(0);
    this.outHead.push(-1);
    this.inHead.push(-1);
  }

  private writeNodeRecord(hash: Hash128, turn: number, batch: number): void {
    const b = Buffer.allocUnsafe(NODE_BYTES);
    b.writeUInt32LE(hash[0], 0);
    b.writeUInt32LE(hash[1], 4);
    b.writeUInt32LE(hash[2], 8);
    b.writeUInt32LE(hash[3], 12);
    b.writeUInt16LE(turn, 16);
    b.writeUInt32LE(batch, 18);
    b.writeUInt16LE(0, 22);
    this.nodesBuf.push(b);
    this.pendingBytes += b.length;
    if (this.pendingBytes > 1 << 20) this.flush();
  }

  // ---------- 边 ----------

  addEdge(parent: number, child: number, intents: PlayerIntent[]): void {
    const enc = encodeIntents(intents);
    const actOff = this.actions.append(enc);
    this.pushEdge(parent, child, actOff, intents.length);
    const b = Buffer.allocUnsafe(EDGE_BYTES);
    const p = splitU64(parent);
    const c = splitU64(child);
    b.writeUInt32LE(p[0], 0);
    b.writeUInt32LE(p[1], 4);
    b.writeUInt32LE(c[0], 8);
    b.writeUInt32LE(c[1], 12);
    b.writeUInt32LE(actOff, 16);
    b.writeUInt16LE(intents.length, 20);
    b.writeUInt16LE(0, 22);
    this.edgesBuf.push(b);
    this.pendingBytes += b.length;
    if (this.pendingBytes > 1 << 20) this.flush();
  }

  private pushEdge(parent: number, child: number, actOff: number, actLen: number): void {
    const idx = this.edgeChild.length;
    this.edgeParent.push(parent);
    this.edgeChild.push(child);
    this.outNext.push(this.outHead[parent]!);
    this.outHead[parent] = idx;
    this.inNext.push(this.inHead[child]!);
    this.inHead[child] = idx;
    if (this.parentOf[child]! < 0) {
      this.parentOf[child] = parent;
      this.actOff[child] = actOff;
      this.actLen[child] = actLen;
    }
  }

  childrenOf(id: number): number[] {
    const out: number[] = [];
    for (let e = this.outHead[id]!; e >= 0; e = this.outNext[e]!) out.push(this.edgeChild[e]!);
    return out;
  }

  parentsOf(id: number): number[] {
    const out: number[] = [];
    for (let e = this.inHead[id]!; e >= 0; e = this.inNext[e]!) out.push(this.edgeParent[e]!);
    return out;
  }

  // ---------- 状态重建 ----------

  stateOf(id: number): GameState {
    if (id === this.meta.rootId) return this.meta.rootState;
    const cached = this.stateCache.get(id);
    if (cached) return cached;

    const chain: number[] = [];
    let cur = id;
    while (cur !== this.meta.rootId) {
      const p = this.parentOf[cur]!;
      if (p < 0) throw new Error(`节点 ${cur} 无法回溯到根`);
      chain.push(cur);
      cur = p;
      if (chain.length > 10000) throw new Error('回溯链过长');
    }
    let s = this.meta.rootState;
    for (let i = chain.length - 1; i >= 0; i--) {
      const node = chain[i]!;
      const len = this.actLen[node]!;
      const off = this.actOff[node]!;
      const intents = decodeIntents(this.actions.read(off, len * INTENT_BYTES), 0, len);
      const seat = s.currentSeat;
      for (const it of intents) {
        const r = applyIntent(s, { actor: { kind: 'PLAYER', seat }, intent: it });
        if (r.ok) s = r.state;
      }
    }
    if (this.stateCache.size > 4000) this.stateCache.clear();
    this.stateCache.set(id, s);
    return s;
  }

  clearStateCache(): void {
    this.stateCache.clear();
  }

  // ---------- 事件 ----------

  emit(ev: Ev): void {
    this.applyEvent(ev);
    const b = Buffer.from(JSON.stringify(ev) + '\n', 'utf8');
    this.eventsBuf.push(b);
    this.pendingBytes += b.length;
    if (this.pendingBytes > 1 << 20) this.flush();
  }

  private applyEvent(ev: Ev): void {
    switch (ev.k) {
      case 'label':
        this.setLabelInMemory(ev.node, ev.v, ev.st, ev.src);
        break;
      case 'human':
        this.setLabelInMemory(ev.node, ev.v, LSTATE_CONFIRMED, LSRC_HUMAN);
        this.requests.set(ev.node, 'closed');
        break;
      case 'unable':
        this.flags[ev.node] = this.flags[ev.node]! | FLAG_ABANDONED;
        this.requests.set(ev.node, 'closed');
        break;
      case 'work':
        this.work.set(ev.node, { anchor: ev.anchor, status: ev.status, batch: ev.batch });
        break;
      case 'req':
        this.requests.set(ev.node, 'pending');
        this.flags[ev.node] = this.flags[ev.node]! | FLAG_REQUESTED;
        break;
      case 'win':
        this.flags[ev.node] = this.flags[ev.node]! | FLAG_WIN_EXPANDED;
        break;
      case 'close':
        this.requests.set(ev.node, 'closed');
        break;
      case 'line':
        this.lineCount++;
        break;
    }
  }

  /** 优先级：confirmed > hypothesis；同优先级 劣 > 优 */
  private setLabelInMemory(node: number, v: 1 | 2, st: 1 | 2, src: number): void {
    const cur = this.labels[node]!;
    if (cur !== LABEL_NONE) {
      const curRank = this.labelStates[node]! * 10 + (cur === LABEL_BAD ? 2 : 1);
      const newRank = st * 10 + (v === LABEL_BAD ? 2 : 1);
      if (newRank < curRank) return;
    }
    this.labels[node] = v;
    this.labelStates[node] = st;
    this.labelSrcs[node] = src;
    this.flags[node] = this.flags[node]! | FLAG_RESOLVED;
  }

  labelOf(node: number): number {
    if (this.flags[node]! & FLAG_ABANDONED) return LABEL_NONE;
    return this.labels[node]!;
  }

  labelStateOf(node: number): number {
    return this.labelStates[node]!;
  }

  // ---------- 落盘 ----------

  flush(): void {
    if (this.nodesBuf.length > 0) {
      fs.appendFileSync(path.join(this.dir, 'nodes.bin'), Buffer.concat(this.nodesBuf));
      this.nodesBuf = [];
    }
    if (this.edgesBuf.length > 0) {
      fs.appendFileSync(path.join(this.dir, 'edges.bin'), Buffer.concat(this.edgesBuf));
      this.edgesBuf = [];
    }
    if (this.eventsBuf.length > 0) {
      fs.appendFileSync(path.join(this.dir, 'events.jsonl'), Buffer.concat(this.eventsBuf));
      this.eventsBuf = [];
    }
    if (this.actions.length > this.actionsFlushed) {
      const chunk = this.actions.read(this.actionsFlushed, this.actions.length - this.actionsFlushed);
      fs.appendFileSync(path.join(this.dir, 'actions.bin'), chunk);
      this.actionsFlushed = this.actions.length;
    }
    this.pendingBytes = 0;
  }

  close(): void {
    this.flush();
  }
}
