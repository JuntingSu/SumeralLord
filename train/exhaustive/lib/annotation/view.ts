// annotation/view.ts — 工作台的只读视图 + 标注写入
//
// 只依赖 RunStore 的稳定接口（open / requests / stateOf / emit / flush）与事件 schema，
// 不解读 nodes.bin / 投影的具体布局 —— 那部分由枚举器负责，随时可能变。
//
// 规模策略（评审 P0-2 的一半）：
//   · events.jsonl 只增量 tail 新行（标签/请求状态），不重开整库；
//   · 只有 nodes.bin 增长（出现新节点）时才整体重开 —— 这是 RunStore 没有增量接口时的上限。
import fs from 'node:fs';
import path from 'node:path';
import type { GameState } from '@dl/shared';
import { FLAG_ABANDONED, LABEL_BAD, LABEL_GOOD, LABEL_NONE, RunStore, type Ev } from '../store.js';
import { perspectiveOf } from '../identity.js';

export interface BoardView {
  rows: number;
  columns: number;
  cylindrical: boolean;
  terrain: number[];
  currentSeat: number;
  /** 刚走完这回合的势力（评价视角） */
  mover: number;
  phase: 'ACTION' | 'ADD_POINT';
  points: Record<string, number>;
  alive: Record<string, boolean>;
  soldiers: Array<{ tile: number; owner: number; strength: number; linked: boolean }>;
}

export type ItemStatus = 'pending' | 'labeled' | 'unable' | 'closed';

export interface ItemView {
  node: number;
  turn: number;
  status: ItemStatus;
  label: 1 | 2 | null;
  labelState: 1 | 2 | null;
  board: BoardView;
}

export interface Counts {
  total: number;
  pending: number;
  labeled: number;
  unable: number;
  closed: number;
}

export interface Snapshot {
  run: string;
  rows: number;
  columns: number;
  counts: Counts;
  items: ItemView[];
  /** 过滤后的总条数（分页前） */
  total: number;
  offset: number;
  limit: number;
  /** 本页中重建失败被跳过的条数 */
  skipped: number;
  error?: string;
}

export interface MetaView {
  run: string;
  rows: number;
  columns: number;
  error?: string;
}

export type Verdict = '优' | '劣' | '无法评价';

const EMPTY_COUNTS: Counts = { total: 0, pending: 0, labeled: 0, unable: 0, closed: 0 };

export class AnnotationView {
  private store: RunStore | null = null;
  private sizes = { nodes: -1, events: -1 };
  /** events.jsonl 已消费到的字节偏移（只消费完整行） */
  private eventOffset = 0;
  /** node → 状态；由首次打开 + 后续事件 tail 维护，避免每次从 RunStore 重新推导 */
  private status = new Map<number, ItemStatus>();
  /** node → 通过 tail 看到的人工标签值（store 内存尚未重放时用它覆盖） */
  private labels = new Map<number, 1 | 2>();
  private lastOpen = 0;
  private error: string | null = null;

  constructor(
    private readonly dir: string,
    private readonly terrain: number[],
  ) {}

  private file(name: string): string {
    return path.join(this.dir, name);
  }

  private size(name: string): number {
    try {
      return fs.statSync(this.file(name)).size;
    } catch {
      return -1;
    }
  }

  private friendly(err: unknown): string {
    const msg = (err as Error).message ?? String(err);
    if (/JSON/i.test(msg)) {
      return `events.jsonl 有坏行/半行（${msg}）。枚举器已能跳过坏行；若仍失败，删掉最后一行不完整的内容`;
    }
    return msg;
  }

  /** 一次打开：读图 + 重放事件 + 建立状态索引 */
  private open(): void {
    this.lastOpen = Date.now();
    try {
      const store = RunStore.open(this.dir);
      this.store = store;
      this.error = null;
      this.sizes.nodes = this.size('nodes.bin');
      this.eventOffset = this.size('events.jsonl');
      this.sizes.events = this.eventOffset;
      this.status.clear();
      this.labels.clear();
      for (const node of store.requests.keys()) this.status.set(node, this.statusFromStore(node));
    } catch (err) {
      this.store = null;
      this.status.clear();
      this.labels.clear();
      this.sizes.nodes = this.size('nodes.bin');
      this.error = this.friendly(err);
    }
  }

  /** 增量消费新事件（只处理状态类事件；图结构变化不在这里） */
  private tailEvents(): void {
    const size = this.size('events.jsonl');
    if (size <= this.eventOffset) return;
    const fd = fs.openSync(this.file('events.jsonl'), 'r');
    const len = size - this.eventOffset;
    const buf = Buffer.allocUnsafe(len);
    fs.readSync(fd, buf, 0, len, this.eventOffset);
    fs.closeSync(fd);

    let start = 0;
    for (let i = 0; i < buf.length; i++) {
      if (buf[i] !== 0x0a) continue;
      const line = buf.subarray(start, i).toString('utf8').trim();
      start = i + 1;
      if (!line) continue;
      try {
        this.applyTailed(JSON.parse(line) as Ev);
      } catch {
        // 坏行跳过（与 RunStore.open 的策略一致）
      }
    }
    this.eventOffset += start; // 只推进到最后一个完整行
    this.sizes.events = size;
  }

  private applyTailed(ev: Ev): void {
    if (ev.k === 'req') {
      if (!this.status.has(ev.node)) this.status.set(ev.node, 'pending');
    } else if (ev.k === 'human') {
      this.status.set(ev.node, 'labeled');
      if (ev.v === 1 || ev.v === 2) this.labels.set(ev.node, ev.v);
    } else if (ev.k === 'unable') {
      this.status.set(ev.node, 'unable');
    } else if (ev.k === 'close') {
      this.status.set(ev.node, 'closed');
    }
  }

  refresh(): void {
    if (!this.store) {
      if (Date.now() - this.lastOpen >= 400) this.open();
      return;
    }
    const nodes = this.size('nodes.bin');
    if (nodes !== this.sizes.nodes) {
      // 出现新节点：必须重开（RunStore 无增量图接口），节流避免抖动
      if (Date.now() - this.lastOpen >= 400) this.open();
      return;
    }
    const events = this.size('events.jsonl');
    if (events > this.eventOffset) this.tailEvents();
  }

  private statusFromStore(node: number): ItemStatus {
    const store = this.store!;
    if (store.requests.get(node) === 'pending') return 'pending';
    if ((store.flags[node] ?? 0) & FLAG_ABANDONED) return 'unable';
    if (store.labelOf(node) !== LABEL_NONE) return 'labeled';
    return 'closed';
  }

  private statusOf(node: number): ItemStatus {
    const st = this.status.get(node);
    if (st) return st;
    return this.store ? this.statusFromStore(node) : 'closed';
  }

  /** 所有被请求过标注的节点（RunStore 内存 + tail 新增） */
  private requestNodes(): number[] {
    const set = new Set<number>();
    if (this.store) for (const n of this.store.requests.keys()) set.add(n);
    for (const n of this.status.keys()) set.add(n);
    return [...set];
  }

  private boardOf(state: GameState): BoardView {
    const seats = [...new Set(state.forces.filter((f) => f.exists).map((f) => f.seat))].sort((a, b) => a - b);
    const points: Record<string, number> = {};
    const alive: Record<string, boolean> = {};
    for (const s of seats) {
      const f = state.forces.find((x) => x.seat === s)!;
      points[String(s)] = f.points;
      alive[String(s)] = f.alive;
    }
    const soldiers: BoardView['soldiers'] = [];
    for (let i = 0; i < state.tiles.length; i++) {
      const s = state.tiles[i]!.soldier;
      if (!s) continue;
      soldiers.push({ tile: i, owner: s.owner, strength: s.strength, linked: s.isLinked });
    }
    return {
      rows: state.rows,
      columns: state.columns,
      cylindrical: state.cylindrical,
      terrain: this.terrain,
      currentSeat: state.currentSeat,
      mover: perspectiveOf(state),
      phase: state.phase === 'ADD_POINT' ? 'ADD_POINT' : 'ACTION',
      points,
      alive,
      soldiers,
    };
  }

  private itemOf(node: number): ItemView | null {
    try {
      const store = this.store!;
      const state = store.stateOf(node);
      const cached = this.labels.get(node);
      const label = cached ?? store.labelOf(node);
      return {
        node,
        turn: store.turns[node] ?? state.turn,
        status: this.statusOf(node),
        label: label === LABEL_GOOD || label === LABEL_BAD ? (label as 1 | 2) : null,
        labelState: (cached !== undefined ? 2 : store.labelStateOf(node) || null) as 1 | 2 | null,
        board: this.boardOf(state),
      };
    } catch {
      return null; // 单个节点重建失败不应拖垮整页
    }
  }

  meta(): MetaView {
    this.refresh();
    if (!this.store) {
      return { run: path.basename(this.dir), rows: 0, columns: 0, error: this.error ?? '运行目录未就绪' };
    }
    const out: MetaView = {
      run: this.store.meta.run,
      rows: this.store.meta.map.rows,
      columns: this.store.meta.map.columns,
    };
    if (this.error) out.error = this.error;
    return out;
  }

  /** 只算计数，不构建任何棋盘 */
  counts(): Counts {
    this.refresh();
    const c: Counts = { ...EMPTY_COUNTS };
    for (const node of this.requestNodes()) {
      c.total++;
      c[this.statusOf(node)]++;
    }
    return c;
  }

  snapshot(includeAll = false, limit = 200, offset = 0): Snapshot {
    this.refresh();
    const m = this.meta();
    const counts: Counts = { ...EMPTY_COUNTS };
    const entries: Array<{ node: number; status: ItemStatus; turn: number }> = [];
    for (const node of this.requestNodes()) {
      const status = this.statusOf(node);
      counts.total++;
      counts[status]++;
      if (includeAll || status === 'pending') {
        entries.push({ node, status, turn: this.store?.turns[node] ?? 0 });
      }
    }
    entries.sort((a, b) => a.turn - b.turn || a.node - b.node);

    const page = entries.slice(offset, offset + limit);
    const items: ItemView[] = [];
    let skipped = 0;
    for (const e of page) {
      const item = this.itemOf(e.node);
      if (item) items.push(item);
      else skipped++;
    }

    const snap: Snapshot = {
      run: m.run,
      rows: m.rows,
      columns: m.columns,
      counts,
      items,
      total: entries.length,
      offset,
      limit,
      skipped,
    };
    if (this.error) snap.error = this.error;
    return snap;
  }

  /** 文件末尾若是半行（无换行），先补一个换行，避免新事件与坏行黏连 */
  private ensureTrailingNewline(): void {
    const file = this.file('events.jsonl');
    let size: number;
    try {
      size = fs.statSync(file).size;
    } catch {
      return;
    }
    if (size === 0) return;
    const fd = fs.openSync(file, 'r');
    const b = Buffer.alloc(1);
    fs.readSync(fd, b, 0, 1, size - 1);
    fs.closeSync(fd);
    if (b[0] !== 0x0a) fs.appendFileSync(file, '\n');
  }

  /** 写入人工标注（human / unable 事件），立即落盘 */
  submit(node: number, verdict: Verdict, by: string): void {
    this.refresh();
    const store = this.store;
    if (!store) throw new Error(this.error ?? '运行目录未就绪');
    if (!Number.isInteger(node) || node < 0 || node >= store.nodeCount) throw new Error(`未知局面 node=${node}`);
    if (!store.requests.has(node) && !this.status.has(node)) throw new Error(`node=${node} 从未请求过标注`);
    // 用增量 tail 后的状态判断，而不是可能落后的 store.requests
    if (this.statusOf(node) !== 'pending') throw new Error(`node=${node} 已标注或已关闭，不可修改`);

    const at = new Date().toISOString();
    const ev: Ev =
      verdict === '无法评价'
        ? { k: 'unable', node, by, at }
        : { k: 'human', node, v: verdict === '优' ? LABEL_GOOD : LABEL_BAD, by, at };

    this.ensureTrailingNewline();
    store.emit(ev);
    store.flush();

    // emit 已更新 store 内存；同步本地状态与偏移，避免下次刷新重复处理
    this.status.set(node, verdict === '无法评价' ? 'unable' : 'labeled');
    this.eventOffset = this.size('events.jsonl');
    this.sizes.events = this.eventOffset;
  }
}
