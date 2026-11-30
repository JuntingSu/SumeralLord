// indexer.ts — 枚举运行目录的增量只读索引
//
// 只做「统计」，不重放局面：nodes.bin 只读 turn 字段，edges/actions 只看文件长度，
// events.jsonl 逐行增量消费。因此 GB 级运行目录也能在秒级给出进度与健康度。
//
// 缓存：temp/exhaustive-viz/<run>.index.json 保存 events 偏移与累计直方图，
// 重启后只 tail 新增事件；events.jsonl 被截断/替换（头部哈希不符）时自动全量重建。
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');
const CACHE_DIR = path.join(REPO_ROOT, 'temp', 'exhaustive-viz');

export const NODE_BYTES = 24;
export const EDGE_BYTES = 24;
const SAMPLE_MS = 10_000;
const SAMPLE_KEEP_MS = 24 * 3600_000;
const CACHE_VERSION = 1;

export type HealthLevel = 'ok' | 'info' | 'warn' | 'crit' | 'off';

export interface HealthItem {
  id: string;
  level: HealthLevel;
  title: string;
  value: string;
  detail: string;
}

export interface LockInfo {
  pid: number;
  at: string | null;
  by: string | null;
  alive: boolean;
}

export interface VizSummary {
  ok: boolean;
  error: string | null;
  run: string;
  name: string;
  dir: string;
  now: number;
  runStart: number;
  elapsedSec: number;
  meta: {
    N: number;
    autoJudgeHigh: number;
    autoJudgeLow: number;
    onLimit: string;
    maxLines: number;
    maxRssMB: number;
    hypothesisSkipTurns: number;
    rows: number;
    columns: number;
    mapPath: string | null;
    mapSha: string | null;
  };
  files: Record<'nodes' | 'edges' | 'actions' | 'events', { bytes: number; mtime: number }>;
  counts: {
    nodes: number;
    edges: number;
    lines: number;
    labels: number;
    labelConf: number;
    labelHyp: number;
    req: number;
    close: number;
    human: number;
    unable: number;
    badLines: number;
    pending: number;
  };
  lineOutcomes: Record<string, number>;
  labels: {
    hypGood: number;
    hypBad: number;
    confGood: number;
    confBad: number;
    sources: Array<{ source: string; hyp: number; conf: number }>;
  };
  closeReasons: Array<{ reason: string; count: number }>;
  unableReasons: Array<{ reason: string; count: number }>;
  work: { open: number; done: number; dropped: number };
  turns: {
    maxTurn: number;
    nodes: number[];
    confGood: number[];
    confBad: number[];
    hypGood: number[];
    hypBad: number[];
    unable: number[];
    lines: number[];
    workOpen: number[];
  };
  deep: { confirmed: number; good: number; bad: number };
  root: { node: number; v: 0 | 1 | 2; st: 0 | 1 | 2; src: number };
  rates: {
    windowSec: number;
    coveredSec: number;
    nodesPerMin: number;
    linesPerMin: number;
    labelsPerMin: number;
    unablePerMin: number;
    openDelta: number;
  } | null;
  series: {
    bucketMs: number;
    points: Array<{
      t: number;
      nodes: number;
      edges: number;
      lines: number;
      labels: number;
      unable: number;
      open: number;
    }>;
  };
  health: HealthItem[];
  healthLevel: HealthLevel;
  recent: {
    finished: Array<{ id: string; outcome: string; from: number; end: number; turn: number }>;
    deep: Array<{ node: number; turn: number; v: number; src: string }>;
    unable: Array<{ node: number; turn: number; by: string }>;
  };
  watch: {
    lock: LockInfo | null;
    annotate: LockInfo | null;
    runLock: LockInfo | null;
    idleSec: number | null;
  };
  rssMB: number | null;
  indexing: {
    active: boolean;
    phase: 'init' | 'nodes' | 'events' | 'done' | 'error';
    bytesRead: number;
    total: number;
    elapsedSec: number;
    linesPerSec: number;
    dataThrough: number;
    eventsTotal: number;
  };
}

interface Counters {
  lines: number;
  lineByOutcome: Record<string, number>;
  hypGood: number;
  hypBad: number;
  confGood: number;
  confBad: number;
  req: number;
  close: number;
  human: number;
  unable: number;
  badLines: number;
  workOpen: number;
  workDone: number;
  workDropped: number;
}

const SRC_NAME: Record<number, string> = {
  0: 'none',
  1: 'terminal',
  2: 'human',
  3: 'prop',
  4: 'doom',
  5: 'score',
};

const OUTCOMES = ['limit', 'win', 'loss', 'decided', 'other'];

const yieldNow = (): Promise<void> => new Promise((r) => setImmediate(r));

function sizeOf(file: string): number {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}

function mtimeOf(file: string): number {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return 0;
  }
}

function pidAlive(pid: number): boolean {
  if (!pid || !Number.isFinite(pid)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function readLock(dir: string, name: string): LockInfo | null {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as {
      pid?: number;
      at?: string;
      by?: string;
    };
    const pid = Number(raw.pid ?? 0);
    return {
      pid,
      at: raw.at ?? null,
      by: raw.by ?? null,
      alive: pidAlive(pid),
    };
  } catch {
    return null;
  }
}

function fmtNum(n: number): string {
  const abs = Math.abs(n);
  if (abs >= 1e8) return (n / 1e8).toFixed(2) + ' 亿';
  if (abs >= 1e4) return (n / 1e4).toFixed(abs >= 1e6 ? 1 : 2) + ' 万';
  return String(Math.round(n));
}

function fmtEta(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes < 0) return '—';
  if (minutes < 1) return '不到 1 分钟';
  if (minutes < 60) return Math.round(minutes) + ' 分钟';
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  return m > 0 ? h + ' 小时 ' + m + ' 分' : h + ' 小时';
}

function fmtRate(n: number): string {
  if (!Number.isFinite(n)) return '—';
  if (n >= 1e4) return (n / 1e4).toFixed(n >= 1e5 ? 1 : 2) + ' 万';
  if (n >= 100) return String(Math.round(n));
  if (n >= 10) return n.toFixed(1);
  return n.toFixed(2);
}

function fmtBytes(n: number): string {
  if (n >= 1 << 30) return (n / (1 << 30)).toFixed(2) + ' GB';
  if (n >= 1 << 20) return (n / (1 << 20)).toFixed(1) + ' MB';
  if (n >= 1 << 10) return (n / (1 << 10)).toFixed(1) + ' KB';
  return n + ' B';
}

function emptyCounters(): Counters {
  return {
    lines: 0,
    lineByOutcome: Object.fromEntries(OUTCOMES.map((o) => [o, 0])),
    hypGood: 0,
    hypBad: 0,
    confGood: 0,
    confBad: 0,
    req: 0,
    close: 0,
    human: 0,
    unable: 0,
    badLines: 0,
    workOpen: 0,
    workDone: 0,
    workDropped: 0,
  };
}

function num(v: unknown, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export class RunIndexer {
  readonly dir: string;
  readonly name: string;
  private meta: any = null;
  private N = 12;
  private rootNode = 0;
  private runStart = 0;

  private counters: Counters = emptyCounters();
  private unableBy: Record<string, number> = {};
  private closeBy: Record<string, number> = {};
  private labelSrc: Record<string, { hyp: number; conf: number }> = {};

  private turns = new Uint16Array(0);
  private workStatus = new Uint8Array(0);
  private nodeCap = 0;
  private turnCount = 0;

  private turnNodes: number[] = [];
  private turnConfGood: number[] = [];
  private turnConfBad: number[] = [];
  private turnHypGood: number[] = [];
  private turnHypBad: number[] = [];
  private turnUnable: number[] = [];
  private turnLines: number[] = [];
  private turnWorkOpen: number[] = [];

  private root: { node: number; v: 0 | 1 | 2; st: 0 | 1 | 2; src: number } = {
    node: 0,
    v: 0,
    st: 0,
    src: 0,
  };

  private samples: VizSummary['series']['points'] = [];
  private lastSampleAt = 0;

  private recentFinished: VizSummary['recent']['finished'] = [];
  private recentDeep: VizSummary['recent']['deep'] = [];
  private recentUnable: VizSummary['recent']['unable'] = [];

  private eventOffset = 0;
  private parsedLines = 0;
  private lastEventAt = 0;
  private dirty = false;
  private lastSaveAt = 0;

  private startedAt = Date.now();
  private phase: VizSummary['indexing']['phase'] = 'init';
  private progressBytes = 0;
  private progressTotal = 0;
  ready = false;
  indexing = true;
  error: string | null = null;

  private timer: NodeJS.Timeout | null = null;
  private tickBusy = false;

  private rssMB: number | null = null;
  private rssAt = 0;

  private cachePath: string;

  constructor(dir: string) {
    this.dir = path.resolve(dir);
    this.name = path.basename(this.dir);
    this.cachePath = path.join(CACHE_DIR, this.name + '.index.json');
  }

  // ---------- 生命周期 ----------

  async start(): Promise<void> {
    try {
      this.meta = JSON.parse(fs.readFileSync(path.join(this.dir, 'meta.json'), 'utf8'));
      this.N = num(this.meta?.search?.N, 12);
      this.rootNode = num(this.meta?.rootId, 0);
      this.root.node = this.rootNode;
      this.runStart = mtimeOf(path.join(this.dir, 'meta.json'));
      this.reset();

      const cache = this.loadCache();
      if (cache) this.restore(cache);

      await this.readNodeTurns();

      if (cache) {
        this.eventOffset = num(cache.offset, 0);
        this.tailEvents();
      } else {
        await this.replayEvents(0);
      }

      this.phase = 'done';
      this.ready = true;
      this.indexing = false;
      this.sample(true);
      this.saveCache(true);
      this.timer = setInterval(() => void this.tick(), 2000);
      this.timer.unref?.();
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
      this.phase = 'error';
      this.indexing = false;
      this.ready = false;
    }
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private reset(): void {
    this.counters = emptyCounters();
    this.unableBy = {};
    this.closeBy = {};
    this.labelSrc = {};
    this.turns = new Uint16Array(0);
    this.workStatus = new Uint8Array(0);
    this.nodeCap = 0;
    this.turnCount = 0;
    this.turnNodes = [];
    this.turnConfGood = [];
    this.turnConfBad = [];
    this.turnHypGood = [];
    this.turnHypBad = [];
    this.turnUnable = [];
    this.turnLines = [];
    this.turnWorkOpen = [];
    this.samples = [];
    this.lastSampleAt = 0;
    this.recentFinished = [];
    this.recentDeep = [];
    this.recentUnable = [];
    this.eventOffset = 0;
    this.parsedLines = 0;
    this.lastEventAt = 0;
    this.dirty = false;
  }

  // ---------- 节点表 ----------

  private ensureNodeCapacity(total: number): void {
    if (total <= this.nodeCap) return;
    const cap = Math.max(total, Math.ceil(this.nodeCap * 1.5), 1 << 16);
    const turns = new Uint16Array(cap);
    turns.set(this.turns);
    this.turns = turns;
    const ws = new Uint8Array(cap);
    ws.set(this.workStatus);
    this.workStatus = ws;
    this.nodeCap = cap;
  }

  private async readNodeTurns(): Promise<void> {
    const nodesPath = path.join(this.dir, 'nodes.bin');
    const total = Math.floor(sizeOf(nodesPath) / NODE_BYTES);
    this.ensureNodeCapacity(total);
    this.phase = 'nodes';
    this.progressBytes = 0;
    this.progressTotal = total * NODE_BYTES;
    this.turnNodes = [];
    if (total === 0) return;

    const fd = fs.openSync(nodesPath, 'r');
    try {
      let done = this.turnCount;
      while (done < total) {
        const n = Math.min(1 << 20, total - done);
        const buf = Buffer.allocUnsafe(n * NODE_BYTES);
        const bytes = fs.readSync(fd, buf, 0, buf.length, done * NODE_BYTES);
        const got = Math.floor(bytes / NODE_BYTES);
        if (got <= 0) break;
        for (let i = 0; i < got; i++) {
          const t = buf.readUInt16LE(i * NODE_BYTES + 16);
          this.turns[done + i] = t;
          this.bumpTurnNode(t);
        }
        done += got;
        this.turnCount = done;
        this.progressBytes = done * NODE_BYTES;
        await yieldNow();
      }
    } finally {
      fs.closeSync(fd);
    }
  }

  private readNodeTurnsSync(): void {
    const nodesPath = path.join(this.dir, 'nodes.bin');
    const total = Math.floor(sizeOf(nodesPath) / NODE_BYTES);
    if (total <= this.turnCount) return;
    this.ensureNodeCapacity(total);
    const fd = fs.openSync(nodesPath, 'r');
    try {
      let done = this.turnCount;
      while (done < total) {
        const n = Math.min(1 << 20, total - done);
        const buf = Buffer.allocUnsafe(n * NODE_BYTES);
        const bytes = fs.readSync(fd, buf, 0, buf.length, done * NODE_BYTES);
        const got = Math.floor(bytes / NODE_BYTES);
        if (got <= 0) break;
        for (let i = 0; i < got; i++) {
          const t = buf.readUInt16LE(i * NODE_BYTES + 16);
          this.turns[done + i] = t;
          this.bumpTurnNode(t);
        }
        done += got;
        this.turnCount = done;
      }
    } finally {
      fs.closeSync(fd);
    }
  }

  private bumpTurnNode(t: number): void {
    this.ensureTurnLen(t);
    this.turnNodes[t] = (this.turnNodes[t] ?? 0) + 1;
  }

  private ensureTurnLen(t: number): void {
    if (!Number.isFinite(t) || t < 0) t = 0;
    const need = t + 1;
    while (this.turnNodes.length < need) this.turnNodes.push(0);
    while (this.turnConfGood.length < need) this.turnConfGood.push(0);
    while (this.turnConfBad.length < need) this.turnConfBad.push(0);
    while (this.turnHypGood.length < need) this.turnHypGood.push(0);
    while (this.turnHypBad.length < need) this.turnHypBad.push(0);
    while (this.turnUnable.length < need) this.turnUnable.push(0);
    while (this.turnLines.length < need) this.turnLines.push(0);
    while (this.turnWorkOpen.length < need) this.turnWorkOpen.push(0);
  }

  private turnOf(node: number): number {
    if (node < 0 || node >= this.turnCount) return 0xffff;
    return this.turns[node];
  }

  private ensureWorkCapacity(total: number): void {
    if (total <= this.nodeCap) return;
    this.ensureNodeCapacity(total);
  }

  // ---------- 事件消费 ----------

  private async replayEvents(from: number): Promise<void> {
    const eventsPath = path.join(this.dir, 'events.jsonl');
    const total = sizeOf(eventsPath);
    this.phase = 'events';
    this.progressBytes = from;
    this.progressTotal = total;
    this.startedAt = this.startedAt || Date.now();
    let off = from;
    const fd = fs.openSync(eventsPath, 'r');
    try {
      while (off < total) {
        const n = Math.min(4 << 20, total - off);
        const buf = Buffer.allocUnsafe(n);
        const bytes = fs.readSync(fd, buf, 0, n, off);
        if (bytes <= 0) break;
        const lastNl = buf.subarray(0, bytes).lastIndexOf(10);
        if (lastNl < 0) break;
        this.consume(buf.subarray(0, lastNl + 1).toString('utf8'));
        off += lastNl + 1;
        this.progressBytes = off;
        this.eventOffset = off;
        await yieldNow();
      }
    } finally {
      fs.closeSync(fd);
    }
    this.eventOffset = off;
  }

  private tailEvents(): void {
    const eventsPath = path.join(this.dir, 'events.jsonl');
    const total = sizeOf(eventsPath);
    if (total <= this.eventOffset) return;
    const fd = fs.openSync(eventsPath, 'r');
    try {
      let off = this.eventOffset;
      while (off < total) {
        const n = Math.min(8 << 20, total - off);
        const buf = Buffer.allocUnsafe(n);
        const bytes = fs.readSync(fd, buf, 0, n, off);
        if (bytes <= 0) break;
        const lastNl = buf.subarray(0, bytes).lastIndexOf(10);
        if (lastNl < 0) break;
        this.consume(buf.subarray(0, lastNl + 1).toString('utf8'));
        off += lastNl + 1;
        this.eventOffset = off;
      }
    } finally {
      fs.closeSync(fd);
    }
  }

  private consume(text: string): void {
    let start = 0;
    while (start < text.length) {
      const nl = text.indexOf('\n', start);
      const end = nl < 0 ? text.length : nl;
      const line = text.slice(start, end).trim();
      start = nl < 0 ? text.length : nl + 1;
      if (!line) continue;
      this.parsedLines++;
      let ev: any;
      try {
        ev = JSON.parse(line);
      } catch {
        this.counters.badLines++;
        continue;
      }
      this.apply(ev);
    }
  }

  private apply(ev: any): void {
    switch (ev.k) {
      case 'line': {
        this.counters.lines++;
        const outcome = OUTCOMES.includes(ev.outcome) ? ev.outcome : 'other';
        this.counters.lineByOutcome[outcome] = (this.counters.lineByOutcome[outcome] ?? 0) + 1;
        const t = num(ev.turn, 0);
        this.ensureTurnLen(t);
        this.turnLines[t] = (this.turnLines[t] ?? 0) + 1;
        if (outcome !== 'limit') {
          this.recentFinished.push({
            id: String(ev.id ?? ''),
            outcome,
            from: num(ev.from, 0),
            end: num(ev.end, 0),
            turn: t,
          });
          if (this.recentFinished.length > 12) this.recentFinished.shift();
        }
        break;
      }
      case 'label': {
        const v = ev.v === 2 ? 2 : 1;
        const st = ev.st === 2 ? 2 : 1;
        const src = SRC_NAME[num(ev.src, 0)] ?? 'other';
        const slot = (this.labelSrc[src] ??= { hyp: 0, conf: 0 });
        if (st === 2) {
          if (v === 1) this.counters.confGood++;
          else this.counters.confBad++;
          slot.conf++;
        } else {
          if (v === 1) this.counters.hypGood++;
          else this.counters.hypBad++;
          slot.hyp++;
        }
        const t = this.turnOf(num(ev.node, -1));
        if (t !== 0xffff) {
          this.ensureTurnLen(t);
          if (st === 2) {
            if (v === 1) this.turnConfGood[t] = (this.turnConfGood[t] ?? 0) + 1;
            else this.turnConfBad[t] = (this.turnConfBad[t] ?? 0) + 1;
          } else {
            if (v === 1) this.turnHypGood[t] = (this.turnHypGood[t] ?? 0) + 1;
            else this.turnHypBad[t] = (this.turnHypBad[t] ?? 0) + 1;
          }
        }
        const node = num(ev.node, -1);
        if (node === this.rootNode) {
          this.root.v = v as 1 | 2;
          this.root.st = st as 1 | 2;
          this.root.src = num(ev.src, 0);
        }
        if (st === 2 && t !== 0xffff && t < this.N) {
          this.recentDeep.push({ node, turn: t, v, src });
          if (this.recentDeep.length > 12) this.recentDeep.shift();
        }
        break;
      }
      case 'req':
        this.counters.req++;
        if (ev.at) this.lastEventAt = Math.max(this.lastEventAt, Date.parse(ev.at) || 0);
        break;
      case 'close': {
        this.counters.close++;
        const reason = String(ev.reason ?? 'other');
        this.closeBy[reason] = (this.closeBy[reason] ?? 0) + 1;
        if (ev.at) this.lastEventAt = Math.max(this.lastEventAt, Date.parse(ev.at) || 0);
        break;
      }
      case 'human':
        this.counters.human++;
        if (ev.at) this.lastEventAt = Math.max(this.lastEventAt, Date.parse(ev.at) || 0);
        break;
      case 'unable': {
        this.counters.unable++;
        const by = String(ev.by ?? 'other');
        this.unableBy[by] = (this.unableBy[by] ?? 0) + 1;
        const node = num(ev.node, -1);
        const t = this.turnOf(node);
        if (t !== 0xffff) {
          this.ensureTurnLen(t);
          this.turnUnable[t] = (this.turnUnable[t] ?? 0) + 1;
          this.recentUnable.push({ node, turn: t, by });
          if (this.recentUnable.length > 8) this.recentUnable.shift();
        }
        if (ev.at) this.lastEventAt = Math.max(this.lastEventAt, Date.parse(ev.at) || 0);
        break;
      }
      case 'work': {
        const node = num(ev.node, -1);
        if (node < 0) break;
        const next = ev.status === 'open' ? 1 : ev.status === 'done' ? 2 : 3;
        const prev = node < this.workStatus.length ? this.workStatus[node] : 0;
        if (prev !== next) {
          if (prev === 1) this.counters.workOpen--;
          else if (prev === 2) this.counters.workDone--;
          else if (prev === 3) this.counters.workDropped--;
          if (next === 1) this.counters.workOpen++;
          else if (next === 2) this.counters.workDone++;
          else this.counters.workDropped++;
          this.ensureWorkCapacity(node + 1);
          this.workStatus[node] = next;
          const t = this.turnOf(node);
          if (t !== 0xffff) {
            this.ensureTurnLen(t);
            this.turnWorkOpen[t] = Math.max(0, (this.turnWorkOpen[t] ?? 0) + (next === 1 ? 1 : prev === 1 ? -1 : 0));
          }
        }
        break;
      }
      default:
        break;
    }
    this.dirty = true;
  }

  // ---------- 周期 tick ----------

  private async tick(): Promise<void> {
    if (this.tickBusy || !this.ready) return;
    this.tickBusy = true;
    try {
      this.readNodeTurnsSync();
      this.tailEvents();
      this.sample();
      this.maybeRss();
      this.saveCache(false);
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
    } finally {
      this.tickBusy = false;
    }
  }

  private sample(force = false): void {
    const now = Date.now();
    if (!force && now - this.lastSampleAt < SAMPLE_MS) return;
    const point = {
      t: now,
      nodes: this.nodeCount(),
      edges: this.edgeCount(),
      lines: this.counters.lines,
      labels: this.labelTotal(),
      unable: this.counters.unable,
      open: this.counters.workOpen,
    };
    const last = this.samples[this.samples.length - 1];
    if (last && now - last.t < SAMPLE_MS / 2) this.samples[this.samples.length - 1] = point;
    else this.samples.push(point);
    const cutoff = now - SAMPLE_KEEP_MS;
    while (this.samples.length > 0 && this.samples[0].t < cutoff) this.samples.shift();
    this.lastSampleAt = now;
    this.dirty = true;
  }

  private maybeRss(): void {
    const now = Date.now();
    if (now - this.rssAt < 15_000) return;
    this.rssAt = now;
    const lock = readLock(this.dir, '.watch.lock');
    if (!lock || !lock.alive) {
      this.rssMB = null;
      return;
    }
    const pid = lock.pid;
    const cmd =
      process.platform === 'win32'
        ? `(Get-Process -Id ${pid} -ErrorAction SilentlyContinue).WorkingSet64`
        : `ps -o rss= -p ${pid}`;
    const exe = process.platform === 'win32' ? 'powershell.exe' : 'sh';
    const args =
      process.platform === 'win32' ? ['-NoProfile', '-Command', cmd] : ['-c', cmd];
    execFile(exe, args, { timeout: 4000, windowsHide: true }, (err, stdout) => {
      if (err) {
        this.rssMB = null;
        return;
      }
      const value = Number(String(stdout).trim());
      if (!Number.isFinite(value) || value <= 0) {
        this.rssMB = null;
        return;
      }
      this.rssMB = process.platform === 'win32' ? value / (1 << 20) : value / 1024;
    });
  }

  // ---------- 缓存 ----------

  private eventsHead(): string {
    try {
      const fd = fs.openSync(path.join(this.dir, 'events.jsonl'), 'r');
      try {
        const buf = Buffer.allocUnsafe(512);
        const bytes = fs.readSync(fd, buf, 0, 512, 0);
        return createHash('sha1').update(buf.subarray(0, bytes)).digest('hex');
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      return '';
    }
  }

  private loadCache(): any | null {
    try {
      const raw = JSON.parse(fs.readFileSync(this.cachePath, 'utf8'));
      if (raw?.v !== CACHE_VERSION) return null;
      if (raw.run !== this.meta?.run) return null;
      if (raw.N !== this.N) return null;
      if (num(raw.offset, 0) > sizeOf(path.join(this.dir, 'events.jsonl'))) return null;
      if (raw.eventsHead !== this.eventsHead()) return null;
      return raw;
    } catch {
      return null;
    }
  }

  private restore(raw: any): void {
    const c = raw.counters;
    if (c && typeof c === 'object') {
      this.counters = { ...emptyCounters(), ...c };
      this.counters.lineByOutcome = {
        ...Object.fromEntries(OUTCOMES.map((o) => [o, 0])),
        ...(c.lineByOutcome ?? {}),
      };
    }
    this.unableBy = { ...(raw.unableBy ?? {}) };
    this.closeBy = { ...(raw.closeBy ?? {}) };
    this.labelSrc = { ...(raw.labelSrc ?? {}) };
    this.turnConfGood = Array.isArray(raw.turnConfGood) ? raw.turnConfGood.slice() : [];
    this.turnConfBad = Array.isArray(raw.turnConfBad) ? raw.turnConfBad.slice() : [];
    this.turnHypGood = Array.isArray(raw.turnHypGood) ? raw.turnHypGood.slice() : [];
    this.turnHypBad = Array.isArray(raw.turnHypBad) ? raw.turnHypBad.slice() : [];
    this.turnUnable = Array.isArray(raw.turnUnable) ? raw.turnUnable.slice() : [];
    this.turnLines = Array.isArray(raw.turnLines) ? raw.turnLines.slice() : [];
    this.turnWorkOpen = Array.isArray(raw.turnWorkOpen) ? raw.turnWorkOpen.slice() : [];
    this.ensureTurnLen(
      Math.max(
        this.turnConfGood.length,
        this.turnConfBad.length,
        this.turnHypGood.length,
        this.turnHypBad.length,
        this.turnUnable.length,
        this.turnLines.length,
        this.turnWorkOpen.length,
        1,
      ) - 1,
    );
    this.root =
      raw.root && typeof raw.root === 'object'
        ? {
            node: num(raw.root.node, this.rootNode),
            v: (raw.root.v === 1 || raw.root.v === 2 ? raw.root.v : 0) as 0 | 1 | 2,
            st: (raw.root.st === 1 || raw.root.st === 2 ? raw.root.st : 0) as 0 | 1 | 2,
            src: num(raw.root.src, 0),
          }
        : this.root;
    this.samples = Array.isArray(raw.samples) ? raw.samples.slice() : [];
    this.recentFinished = Array.isArray(raw.recentFinished) ? raw.recentFinished.slice() : [];
    this.recentDeep = Array.isArray(raw.recentDeep) ? raw.recentDeep.slice() : [];
    this.recentUnable = Array.isArray(raw.recentUnable) ? raw.recentUnable.slice() : [];
    this.lastEventAt = num(raw.lastEventAt, 0);
    this.dirty = false;
  }

  private saveCache(force: boolean): void {
    if (!this.ready) return;
    const now = Date.now();
    if (!force && (!this.dirty || now - this.lastSaveAt < 20_000)) return;
    try {
      fs.mkdirSync(CACHE_DIR, { recursive: true });
      const data = {
        v: CACHE_VERSION,
        savedAt: new Date(now).toISOString(),
        run: this.meta?.run ?? this.name,
        N: this.N,
        offset: this.eventOffset,
        eventsSize: sizeOf(path.join(this.dir, 'events.jsonl')),
        eventsHead: this.eventsHead(),
        counters: this.counters,
        unableBy: this.unableBy,
        closeBy: this.closeBy,
        labelSrc: this.labelSrc,
        turnConfGood: this.turnConfGood,
        turnConfBad: this.turnConfBad,
        turnHypGood: this.turnHypGood,
        turnHypBad: this.turnHypBad,
        turnUnable: this.turnUnable,
        turnLines: this.turnLines,
        turnWorkOpen: this.turnWorkOpen,
        root: this.root,
        samples: this.samples,
        recentFinished: this.recentFinished,
        recentDeep: this.recentDeep,
        recentUnable: this.recentUnable,
        lastEventAt: this.lastEventAt,
      };
      const tmp = this.cachePath + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(data));
      fs.renameSync(tmp, this.cachePath);
      this.dirty = false;
      this.lastSaveAt = now;
    } catch {
      // 缓存失败不影响主流程
    }
  }

  // ---------- 对外摘要 ----------

  private nodeCount(): number {
    return Math.floor(sizeOf(path.join(this.dir, 'nodes.bin')) / NODE_BYTES);
  }

  private edgeCount(): number {
    return Math.floor(sizeOf(path.join(this.dir, 'edges.bin')) / EDGE_BYTES);
  }

  private labelTotal(): number {
    const c = this.counters;
    return c.hypGood + c.hypBad + c.confGood + c.confBad;
  }

  private pending(): number {
    const c = this.counters;
    return Math.max(0, c.req - c.close - c.human - c.unable);
  }

  summary(): VizSummary {
    const now = Date.now();
    const eventsPath = path.join(this.dir, 'events.jsonl');
    const eventsSize = sizeOf(eventsPath);
    const eventsMtime = mtimeOf(eventsPath);
    const idleSec = eventsMtime ? Math.max(0, Math.round((now - eventsMtime) / 1000)) : null;

    const watch = readLock(this.dir, '.watch.lock');
    const annotate = readLock(this.dir, '.annotate.lock');
    const runLock = readLock(this.dir, '.run.lock');

    const search = this.meta?.search ?? {};
    const N = this.N;
    const maxLines = num(search.maxLines, 1_000_000);
    const onLimit = String(search.onLimit ?? 'abandon');
    const maxRssMB = num(search.maxRssMB, 6000);
    const autoJudgeHigh = num(search.autoJudgeHigh, 0.4);
    const autoJudgeLow = num(search.autoJudgeLow, -0.05);

    const maxTurn = Math.max(
      N + 2,
      this.turnNodes.length,
      this.turnLines.length,
      this.turnUnable.length,
      this.turnConfGood.length,
    );
    this.ensureTurnLen(maxTurn - 1);
    const cut = (a: number[]): number[] => a.slice(0, maxTurn).map((x) => x || 0);

    const deepConfirmed = () => {
      let good = 0;
      let bad = 0;
      for (let t = 0; t < Math.min(N, this.turnConfGood.length); t++) {
        good += this.turnConfGood[t] ?? 0;
        bad += this.turnConfBad[t] ?? 0;
      }
      return { confirmed: good + bad, good, bad };
    };

    const rates = this.computeRates(now);
    const health = this.computeHealth({
      now,
      idleSec,
      watch,
      annotate,
      maxLines,
      onLimit,
      maxRssMB,
      rates,
    });

    const healthLevel: HealthLevel = health.some((h) => h.level === 'crit')
      ? 'crit'
      : health.some((h) => h.level === 'warn')
        ? 'warn'
        : health.some((h) => h.level === 'ok')
          ? 'ok'
          : 'off';

    const files = {
      nodes: { bytes: sizeOf(path.join(this.dir, 'nodes.bin')), mtime: mtimeOf(path.join(this.dir, 'nodes.bin')) },
      edges: { bytes: sizeOf(path.join(this.dir, 'edges.bin')), mtime: mtimeOf(path.join(this.dir, 'edges.bin')) },
      actions: { bytes: sizeOf(path.join(this.dir, 'actions.bin')), mtime: mtimeOf(path.join(this.dir, 'actions.bin')) },
      events: { bytes: eventsSize, mtime: eventsMtime },
    };

    return {
      ok: !this.error,
      error: this.error,
      run: String(this.meta?.run ?? this.name),
      name: this.name,
      dir: this.dir,
      now,
      runStart: this.runStart,
      elapsedSec: Math.max(0, Math.round((now - this.runStart) / 1000)),
      meta: {
        N,
        autoJudgeHigh,
        autoJudgeLow,
        onLimit,
        maxLines,
        maxRssMB,
        hypothesisSkipTurns: num(search.hypothesisSkipTurns, 4),
        rows: num(this.meta?.map?.rows, 9),
        columns: num(this.meta?.map?.columns, 9),
        mapPath: this.meta?.map?.path ?? null,
        mapSha: this.meta?.map?.sha256 ?? null,
      },
      files,
      counts: {
        nodes: this.nodeCount(),
        edges: this.edgeCount(),
        lines: this.counters.lines,
        labels: this.labelTotal(),
        labelConf: this.counters.confGood + this.counters.confBad,
        labelHyp: this.counters.hypGood + this.counters.hypBad,
        req: this.counters.req,
        close: this.counters.close,
        human: this.counters.human,
        unable: this.counters.unable,
        badLines: this.counters.badLines,
        pending: this.pending(),
      },
      lineOutcomes: { ...this.counters.lineByOutcome },
      labels: {
        hypGood: this.counters.hypGood,
        hypBad: this.counters.hypBad,
        confGood: this.counters.confGood,
        confBad: this.counters.confBad,
        sources: Object.entries(this.labelSrc)
          .map(([source, v]) => ({ source, hyp: v.hyp, conf: v.conf }))
          .sort((a, b) => b.hyp + b.conf - (a.hyp + a.conf)),
      },
      closeReasons: Object.entries(this.closeBy)
        .map(([reason, count]) => ({ reason, count }))
        .sort((a, b) => b.count - a.count),
      unableReasons: Object.entries(this.unableBy)
        .map(([reason, count]) => ({ reason, count }))
        .sort((a, b) => b.count - a.count),
      work: {
        open: this.counters.workOpen,
        done: this.counters.workDone,
        dropped: this.counters.workDropped,
      },
      turns: {
        maxTurn,
        nodes: cut(this.turnNodes),
        confGood: cut(this.turnConfGood),
        confBad: cut(this.turnConfBad),
        hypGood: cut(this.turnHypGood),
        hypBad: cut(this.turnHypBad),
        unable: cut(this.turnUnable),
        lines: cut(this.turnLines),
        workOpen: cut(this.turnWorkOpen),
      },
      deep: deepConfirmed(),
      root: { ...this.root },
      rates,
      series: { bucketMs: SAMPLE_MS, points: this.samples.slice(-1440) },
      health,
      healthLevel,
      recent: {
        finished: this.recentFinished.slice(-12).reverse(),
        deep: this.recentDeep.slice(-12).reverse(),
        unable: this.recentUnable.slice(-8).reverse(),
      },
      watch: { lock: watch, annotate, runLock, idleSec },
      rssMB: this.rssMB === null ? null : Math.round(this.rssMB),
      indexing: {
        active: this.indexing,
        phase: this.phase,
        bytesRead: this.progressBytes,
        total: this.progressTotal,
        elapsedSec: Math.max(0, Math.round((Date.now() - this.startedAt) / 1000)),
        linesPerSec: Math.round(this.parsedLines / Math.max(0.001, (Date.now() - this.startedAt) / 1000)),
        dataThrough: this.eventOffset,
        eventsTotal: eventsSize,
      },
    };
  }

  private computeRates(now: number): VizSummary['rates'] {
    void now;
    const pts = this.samples;
    if (pts.length < 2) return null;
    const end = pts[pts.length - 1];
    const windowSec = 300;
    let start = pts[0];
    for (let i = pts.length - 1; i >= 0; i--) {
      if (pts[i].t <= end.t - windowSec * 1000) {
        start = pts[i];
        break;
      }
    }
    const coveredSec = Math.max(1, (end.t - start.t) / 1000);
    const perMin = (a: number, b: number): number => ((b - a) / coveredSec) * 60;
    return {
      windowSec,
      coveredSec: Math.round(coveredSec),
      nodesPerMin: perMin(start.nodes, end.nodes),
      linesPerMin: perMin(start.lines, end.lines),
      labelsPerMin: perMin(start.labels, end.labels),
      unablePerMin: perMin(start.unable, end.unable),
      openDelta: end.open - start.open,
    };
  }

  private computeHealth(ctx: {
    now: number;
    idleSec: number | null;
    watch: LockInfo | null;
    annotate: LockInfo | null;
    maxLines: number;
    onLimit: string;
    maxRssMB: number;
    rates: VizSummary['rates'];
  }): HealthItem[] {
    const out: HealthItem[] = [];
    const { idleSec, watch, annotate, maxLines, onLimit, maxRssMB, rates } = ctx;
    const c = this.counters;
    const pending = this.pending();
    const rank: Record<HealthLevel, number> = { off: 0, ok: 1, info: 2, warn: 3, crit: 4 };
    const worse = (a: HealthLevel, b: HealthLevel): HealthLevel => (rank[a] >= rank[b] ? a : b);
    const push = (id: string, title: string, value: string, detail: string, level: HealthLevel): void => {
      out.push({ id, title, value, detail, level });
    };

    // 1. 运行：进程存活 + 数据新鲜度 + 队列/坏行/双写/RSS，合成一条
    let runLevel: HealthLevel;
    let runValue: string;
    let runDetail: string;
    if (!watch) {
      const recent = idleSec !== null && idleSec < 120;
      runLevel = recent ? 'info' : 'off';
      runValue = recent ? '刚停止' : '未运行';
      runDetail = recent
        ? `没有 .watch.lock，但 events 在 ${idleSec}s 前仍有写入`
        : '未检测到 --watch 进程锁文件';
    } else if (!watch.alive) {
      runLevel = 'warn';
      runValue = '锁文件残留';
      runDetail = `pid ${watch.pid} 已不存在；确认退出后可删除 .watch.lock`;
    } else {
      const idle = idleSec ?? 0;
      runLevel = idle <= 60 ? 'ok' : idle <= 300 ? 'warn' : 'crit';
      runValue = idle <= 60 ? '运行中' : idle <= 300 ? '疑似停滞' : '停滞';
      runDetail = `pid ${watch.pid} 存活 · events ${idle}s 前写入`;
    }
    const notes: string[] = [];
    if (pending > 0) {
      notes.push(`待标注 ${fmtNum(pending)}`);
      if (onLimit !== 'request') runLevel = worse(runLevel, 'warn');
    }
    if (c.badLines > 0) {
      notes.push(`坏行 ${fmtNum(c.badLines)}`);
      runLevel = worse(runLevel, 'warn');
    }
    if (annotate?.alive) {
      notes.push(`标注进程 pid ${annotate.pid} 仍在运行`);
      runLevel = worse(runLevel, 'warn');
    }
    if (maxRssMB > 0) {
      if (this.rssMB === null) {
        notes.push(`RSS 未知 / 上限 ${maxRssMB}MB`);
      } else {
        const pct = (this.rssMB / maxRssMB) * 100;
        notes.push(`RSS ${Math.round(this.rssMB)} / ${maxRssMB}MB`);
        if (pct >= 95) runLevel = 'crit';
        else if (pct >= 80) runLevel = worse(runLevel, 'warn');
      }
    }
    if (notes.length) runDetail += ' · ' + notes.join(' · ');
    push('run', '运行', runValue, runDetail, runLevel);

    // 2. 线预算
    if (maxLines > 0) {
      const pct = (c.lines / maxLines) * 100;
      const level: HealthLevel = pct >= 100 ? 'crit' : pct >= 80 ? 'warn' : 'ok';
      const remain = Math.max(0, maxLines - c.lines);
      const perMin = rates?.linesPerMin ?? 0;
      const eta = perMin > 0 ? remain / perMin : null;
      push(
        'budget',
        '线预算',
        `${pct.toFixed(1)}%`,
        `${fmtNum(c.lines)} / ${fmtNum(maxLines)} 条 greedy 线` +
          (pct < 100 && eta != null ? ` · 按当前速率约 ${fmtEta(eta)} 后触顶` : ''),
        level,
      );
    } else {
      push('budget', '线预算', '不限', 'maxLines=0（未设全局线数上限）', 'info');
    }

    // 3. 工作项队列
    const openDelta = rates?.openDelta ?? 0;
    const openLevel: HealthLevel =
      c.workOpen === 0 ? 'ok' : openDelta > 0 ? (openDelta >= 50 ? 'warn' : 'info') : 'ok';
    push(
      'work',
      '工作队列',
      `开放 ${fmtNum(c.workOpen)}`,
      `done ${fmtNum(c.workDone)} · dropped ${fmtNum(c.workDropped)}${
        rates ? ` · 近 ${Math.round(rates.coveredSec / 60)} 分钟 ${openDelta >= 0 ? '+' : ''}${openDelta}` : ''
      }`,
      openLevel,
    );

    // 4. 局面多样性
    if (rates && rates.coveredSec >= 120) {
      const stalled = rates.linesPerMin >= 60 && rates.nodesPerMin < 1;
      const noLabels = rates.linesPerMin >= 60 && rates.labelsPerMin < 1;
      push(
        'diversity',
        '局面多样性',
        stalled ? '停滞' : fmtRate(rates.nodesPerMin) + ' / 分',
        stalled
          ? `近 ${Math.round(rates.coveredSec / 60)} 分钟线 +${fmtRate(rates.linesPerMin)}/分、局面 +${fmtRate(
              rates.nodesPerMin,
            )}/分、标签 +${fmtRate(rates.labelsPerMin)}/分：线仍在抽，但都是已有局面${
              noLabels ? '，且没有新标签' : ''
            }`
          : `局面 +${fmtRate(rates.nodesPerMin)}/分 · 线 +${fmtRate(rates.linesPerMin)}/分 · 标签 +${fmtRate(
              rates.labelsPerMin,
            )}/分`,
        stalled ? 'warn' : 'ok',
      );
    } else {
      push('diversity', '局面多样性', '等待采样', '至少需要约 2 分钟采样才能判断线的产出是否还在带来新局面', 'info');
    }

    // 5. 提前判定
    const deep = this.deepConfirmedForHealth();
    if (c.lines >= 200 && deep.confirmed === 0) {
      push(
        'deep',
        '提前判定',
        '尚无',
        `已跑 ${fmtNum(c.lines)} 条线，turn<${this.N} 仍没有 confirmed 结论；确认是否只靠上限收口`,
        'warn',
      );
    } else {
      push(
        'deep',
        '提前判定',
        `${fmtNum(deep.confirmed)} 个`,
        `turn<${this.N} confirmed：优 ${fmtNum(deep.good)} / 劣 ${fmtNum(deep.bad)}`,
        deep.confirmed > 0 ? 'ok' : 'info',
      );
    }

    // 6. 未定义收口
    if (c.lines > 0) {
      const ratio = c.unable / c.lines;
      push(
        'unable',
        '未定义收口',
        `${(ratio * 100).toFixed(1)}%`,
        `${fmtNum(c.unable)} 条 unable / ${fmtNum(c.lines)} 条线${
          ratio >= 0.95 ? '，几乎全部路径都在上限处放弃' : ''
        }`,
        ratio >= 0.95 ? 'warn' : 'ok',
      );
    }

    // 7. 根节点
    if (this.root.v === 1 || this.root.v === 2) {
      push(
        'root',
        '根节点',
        `${this.root.st === 2 ? 'confirmed' : 'hypothesis'} ${this.root.v === 1 ? '优' : '劣'}`,
        `来源 ${SRC_NAME[this.root.src] ?? 'other'} · node ${this.root.node}`,
        this.root.st === 2 ? 'ok' : 'info',
      );
    } else {
      push('root', '根节点', '未判定', '枚举尚未对根局面产生任何标签', 'info');
    }

    return out;
  }

  private deepConfirmedForHealth(): { confirmed: number; good: number; bad: number } {
    let good = 0;
    let bad = 0;
    for (let t = 0; t < Math.min(this.N, this.turnConfGood.length); t++) {
      good += this.turnConfGood[t] ?? 0;
      bad += this.turnConfBad[t] ?? 0;
    }
    return { confirmed: good + bad, good, bad };
  }
}

/** 运行目录列表（供页面切换） */
export function listRuns(runsRoot: string): Array<{
  name: string;
  run: string;
  N: number;
  eventsBytes: number;
  nodes: number;
  mtime: number;
  watchAlive: boolean;
}> {
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(runsRoot, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: Array<{
    name: string;
    run: string;
    N: number;
    eventsBytes: number;
    nodes: number;
    mtime: number;
    watchAlive: boolean;
  }> = [];
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const dir = path.join(runsRoot, ent.name);
    const metaPath = path.join(dir, 'meta.json');
    if (!fs.existsSync(metaPath)) continue;
    let meta: any = null;
    try {
      meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    } catch {
      continue;
    }
    const lock = readLock(dir, '.watch.lock');
    out.push({
      name: ent.name,
      run: String(meta?.run ?? ent.name),
      N: num(meta?.search?.N, 12),
      eventsBytes: sizeOf(path.join(dir, 'events.jsonl')),
      nodes: Math.floor(sizeOf(path.join(dir, 'nodes.bin')) / NODE_BYTES),
      mtime: mtimeOf(path.join(dir, 'events.jsonl')),
      watchAlive: !!lock?.alive,
    });
  }
  out.sort((a, b) => b.mtime - a.mtime);
  return out;
}

export { fmtBytes };
