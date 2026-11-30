// trace.ts — 回溯一个局面是怎么从根走出来的
//
//   npx tsx train/exhaustive/scripts/trace.ts <runDir> <node> [--html=out.html]
//   npx tsx train/exhaustive/scripts/trace.ts <runDir> --turn=3 --verdict=good|bad [--html=...]
//
// 只读：nodes.bin 取 turn / hash，edges.bin 建 parent/action 索引，actions.bin 解意图，
// events.jsonl 流式找标签与产生它的 line。不会打开 RunStore（7M+ 节点时内存更省）。
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { applyIntent } from '@dl/shared';
import type { GameState, PlayerIntent } from '@dl/shared';
import { INTENT_BYTES, decodeIntents } from '../lib/codec.js';
import { hashState, perspectiveOf } from '../lib/identity.js';
import { heuristicScore } from '../lib/score.js';

const NODE_BYTES = 24;
const EDGE_BYTES = 24;

const SRC_NAME: Record<number, string> = {
  0: 'none',
  1: 'terminal',
  2: 'human',
  3: 'prop',
  4: 'doom',
  5: 'score',
};

const TERRAIN_CHAR: Record<number, string> = {
  0: '.',
  1: 'C',
  3: '~',
  4: '^',
  5: ' ',
};

const TERRAIN_NAME: Record<number, string> = {
  0: '平原',
  1: '据点',
  3: '海洋',
  4: '山地',
  5: '虚空',
};

interface LabelEvent {
  k: 'label';
  node: number;
  v: 1 | 2;
  st: 1 | 2;
  src: number;
  w?: { line?: string; from?: number; rule?: string; [k: string]: unknown };
}

interface LineEvent {
  k: 'line';
  id: string;
  from: number;
  cand: number;
  seed: number;
  end: number;
  outcome: string;
  turn: number;
  draws: number;
  path: number[];
}

function arg(name: string, fallback?: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (hit) return hit.slice(name.length + 3);
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : fallback;
}

function fmt(n: number): string {
  return n.toLocaleString('zh-CN');
}

function coord(tile: number, columns: number): string {
  return `r${Math.floor(tile / columns)}c${tile % columns}`;
}

function cellChar(state: GameState, tile: number): string {
  const t = state.tiles[tile]!;
  const s = t.soldier;
  if (!s) return ' ' + (TERRAIN_CHAR[t.terrain] ?? '?') + ' ';
  const strength = s.strength.toString(36);
  return String(s.owner) + strength + (s.isLinked ? '-' : '!');
}

function renderBoard(state: GameState): string {
  const cols = state.columns;
  const rows = state.rows;
  const out: string[] = [];
  const head = '    ' + Array.from({ length: cols }, (_, c) => String(c).padEnd(4)).join('');
  out.push(head);
  for (let row = rows - 1; row >= 0; row--) {
    const indent = row % 2 ? '  ' : '';
    let line = `r${String(row).padStart(2)} ${indent}`;
    for (let col = 0; col < cols; col++) {
      line += cellChar(state, row * cols + col) + ' ';
    }
    out.push(line);
  }
  out.push('    图例：1/2=势力(蓝/红) · 数字=兵力(36 进制) · -连兵 !断兵 · .=平原 C=据点 ~=海洋 ^=山地');
  return out.join('\n');
}

function fmtIntent(intent: PlayerIntent, columns: number): string {
  switch (intent.intentType) {
    case 'MOVE':
      return `MOVE ${coord(intent.from, columns)}→${coord(intent.to, columns)}`;
    case 'ATTACK':
      return `ATTACK ${coord(intent.from, columns)}→${coord(intent.to, columns)}`;
    case 'ADD_POINT':
      return `ADD_POINT ${coord(intent.coordinate, columns)} +${intent.amount}`;
    case 'SWITCH_PHASE':
      return 'SWITCH_PHASE';
    case 'SURRENDER':
      return `SURRENDER seat${(intent as { seat?: number }).seat ?? '?'}`;
    default:
      return JSON.stringify(intent);
  }
}

interface TraceStep {
  node: number;
  turn: number;
  fromState: GameState | null;
  state: GameState;
  intents: PlayerIntent[];
  mover: number | null;
  points: string;
  score: number;
  hashOk: boolean;
}

interface Args {
  runDir: string;
  node: number | null;
  turn: number | null;
  verdict: 'good' | 'bad' | null;
  html: string | null;
}

function parseArgs(): Args {
  const positional = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  if (!positional[0]) {
    console.error(
      'usage: trace.ts <runDir> <node> [--html=out.html]\n' +
        '       trace.ts <runDir> --turn=3 --verdict=good|bad [--html=out.html]',
    );
    process.exit(1);
  }
  const nodeArg = positional[1];
  const turnRaw = arg('turn');
  const verdictRaw = (arg('verdict') ?? '').toLowerCase();
  return {
    runDir: path.resolve(positional[0]),
    node: nodeArg ? Number(nodeArg) : null,
    turn: turnRaw ? Number(turnRaw) : null,
    verdict: verdictRaw === 'good' ? 'good' : verdictRaw === 'bad' ? 'bad' : null,
    html: arg('html') ? path.resolve(arg('html')!) : null,
  };
}

class RunFiles {
  readonly meta: any;
  readonly nodes: Buffer;
  readonly edges: Buffer;
  readonly actions: Buffer;
  readonly turns: Uint16Array;
  readonly parent: Int32Array;
  readonly actOff: Uint32Array;
  readonly actLen: Uint16Array;

  constructor(readonly dir: string) {
    this.meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
    this.nodes = fs.readFileSync(path.join(dir, 'nodes.bin'));
    this.edges = fs.readFileSync(path.join(dir, 'edges.bin'));
    this.actions = fs.readFileSync(path.join(dir, 'actions.bin'));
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
      if (child < n && this.parent[child]! < 0) {
        this.parent[child] = parent;
        this.actOff[child] = this.edges.readUInt32LE(o + 16);
        this.actLen[child] = this.edges.readUInt16LE(o + 20);
      }
    }
  }

  get nodeCount(): number {
    return this.turns.length;
  }

  turnOf(node: number): number {
    return node >= 0 && node < this.turns.length ? this.turns[node]! : 0xffff;
  }

  hashAt(node: number): number[] {
    const o = node * NODE_BYTES;
    return [
      this.nodes.readUInt32LE(o),
      this.nodes.readUInt32LE(o + 4),
      this.nodes.readUInt32LE(o + 8),
      this.nodes.readUInt32LE(o + 12),
    ];
  }

  chainTo(node: number): number[] {
    const out: number[] = [];
    let cur = node;
    for (let guard = 0; guard < 10000; guard++) {
      out.push(cur);
      if (cur === this.meta.rootId) break;
      const p = this.parent[cur]!;
      if (p < 0) throw new Error(`节点 ${cur} 没有父节点，且不是 root ${this.meta.rootId}`);
      cur = p;
    }
    if (out[out.length - 1] !== this.meta.rootId) throw new Error('回溯链没有到达 root');
    return out.reverse();
  }

  intentsOf(node: number): PlayerIntent[] {
    const len = this.actLen[node]!;
    const off = this.actOff[node]!;
    if (len === 0) return [];
    return decodeIntents(this.actions, off, len);
  }

  replay(chain: number[]): TraceStep[] {
    const pointsMax = this.meta.identity?.pointsMax ?? 2048;
    let state: GameState = this.meta.rootState;
    const steps: TraceStep[] = [];
    for (let i = 0; i < chain.length; i++) {
      const id = chain[i]!;
      if (i === 0) {
        steps.push({
          node: id,
          turn: this.turnOf(id),
          fromState: null,
          state,
          intents: [],
          mover: null,
          points: pointsOf(state),
          score: heuristicScore(state, perspectiveOf(state)),
          hashOk: true,
        });
        continue;
      }
      const fromState = state;
      const seat = fromState.currentSeat;
      const intents = this.intentsOf(id);
      let cur = fromState;
      for (const intent of intents) {
        const r = applyIntent(cur, { actor: { kind: 'PLAYER', seat }, intent });
        if (!r.ok) {
          throw new Error(`节点 ${chain[i - 1]} → ${id} 的第 ${intents.indexOf(intent) + 1} 个意图失败：${r.reason}`);
        }
        cur = r.state;
      }
      const h = hashState(cur, pointsMax);
      const want = this.hashAt(id);
      const hashOk = h.every((v, k) => v === want[k]);
      state = cur;
      steps.push({
        node: id,
        turn: this.turnOf(id),
        fromState,
        state,
        intents,
        mover: seat,
        points: pointsOf(state),
        score: heuristicScore(state, perspectiveOf(state)),
        hashOk,
      });
    }
    return steps;
  }
}

function pointsOf(state: GameState): string {
  return state.forces
    .filter((f) => f.exists)
    .map((f) => `seat${f.seat}:${f.points}`)
    .join(' ');
}

async function findTarget(files: RunFiles, turn: number, verdict: 'good' | 'bad'): Promise<number> {
  const want = verdict === 'good' ? 1 : 2;
  const rl = readline.createInterface({
    input: fs.createReadStream(path.join(files.dir, 'events.jsonl')),
    crlfDelay: Infinity,
  });
  for await (const line of rl) {
    if (!line || !line.includes('"label"')) continue;
    let e: any;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (e.k !== 'label' || e.st !== 2 || e.v !== want) continue;
    if (files.turnOf(e.node) !== turn) continue;
    rl.close();
    return e.node;
  }
  throw new Error(`找不到 turn=${turn} 的 confirmed ${verdict === 'good' ? '优' : '劣'} 局面`);
}

async function collectEvents(
  files: RunFiles,
  chain: number[],
  target: number,
): Promise<{ labels: LabelEvent[]; lines: LineEvent[] }> {
  const chainSet = new Set(chain);
  const labels: LabelEvent[] = [];
  const lineIds = new Set<string>();
  const evPath = path.join(files.dir, 'events.jsonl');
  {
    const rl = readline.createInterface({ input: fs.createReadStream(evPath), crlfDelay: Infinity });
    for await (const line of rl) {
      if (!line || !line.includes('"label"')) continue;
      let e: any;
      try {
        e = JSON.parse(line);
      } catch {
        continue;
      }
      if (e.k !== 'label' || !chainSet.has(e.node)) continue;
      labels.push(e as LabelEvent);
      if (e.w?.line) lineIds.add(String(e.w.line));
    }
  }
  const lines: LineEvent[] = [];
  {
    const rl = readline.createInterface({ input: fs.createReadStream(evPath), crlfDelay: Infinity });
    for await (const line of rl) {
      if (!line || !line.includes('"line"')) continue;
      let e: any;
      try {
        e = JSON.parse(line);
      } catch {
        continue;
      }
      if (e.k !== 'line') continue;
      // 只保留「标签 witness 指定的 line」和「以目标为 end 的 line」；
      // 不要把所有经过 chain 节点的 line 都收进来（根节点会被所有线经过）。
      if (lineIds.has(String(e.id)) || e.end === target) {
        if (!lines.some((x) => x.id === e.id)) lines.push(e as LineEvent);
      }
    }
  }
  void target;
  return { labels, lines };
}

function labelText(e: LabelEvent): string {
  return `${e.st === 2 ? 'confirmed' : 'hypothesis'} ${e.v === 1 ? '优' : '劣'} · 来源 ${SRC_NAME[e.src] ?? e.src}`;
}

function causalLines(labels: LabelEvent[], lines: LineEvent[], target: number): string[] {
  const out: string[] = [];
  for (const l of labels) {
    if (l.node === target) out.push(`node ${l.node}：${labelText(l)}${l.w ? ' · ' + JSON.stringify(l.w) : ''}`);
  }
  for (const l of labels) {
    if (l.node === target) continue;
    if (l.src === 3) {
      const from = l.w?.from;
      out.push(
        `node ${l.node}：${labelText(l)} — 子局面 ${from} 判优，按「∃ 优子局面 ⇒ 父局面劣」推出${
          l.w?.rule ? `（${l.w.rule}）` : ''
        }`,
      );
    } else {
      out.push(`node ${l.node}：${labelText(l)}${l.w ? ' · ' + JSON.stringify(l.w) : ''}`);
    }
  }
  for (const line of lines) {
    out.push(
      `line ${line.id}：${line.from} → ${line.end} · outcome=${line.outcome} · turn=${line.turn} · draws=${line.draws} · seed=${line.seed}` +
        (line.path?.length ? ` · path=${line.path.join(' → ')}` : ''),
    );
  }
  return out;
}

// ---------- HTML ----------

const OWNER_COLOR: Record<number, string> = {
  1: '#55b3ff',
  2: '#ff6b6b',
};

function hexPoints(cx: number, cy: number, r: number): string {
  const pts: string[] = [];
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 180) * (60 * i - 30);
    pts.push(`${(cx + r * Math.cos(a)).toFixed(2)},${(cy + r * Math.sin(a)).toFixed(2)}`);
  }
  return pts.join(' ');
}

function svgBoard(step: TraceStep): string {
  const R = 24;
  const PAD = 12;
  const state = step.state;
  const rows = state.rows;
  const cols = state.columns;
  const HEX_W = Math.sqrt(3) * R;
  const width = PAD * 2 + cols * HEX_W + HEX_W / 2;
  const height = PAD * 2 + (rows - 1) * 1.5 * R + 2 * R;
  const parts: string[] = [];
  parts.push(`<svg viewBox="0 0 ${width.toFixed(1)} ${height.toFixed(1)}" class="board" role="img" aria-label="node ${step.node} 棋盘">`);
  parts.push('<defs>');
  parts.push('<marker id="arrow-move" markerWidth="7" markerHeight="7" refX="5.5" refY="3.5" orient="auto"><path d="M0,0 L7,3.5 L0,7 Z" fill="#9ad0ff"/></marker>');
  parts.push('<marker id="arrow-attack" markerWidth="7" markerHeight="7" refX="5.5" refY="3.5" orient="auto"><path d="M0,0 L7,3.5 L0,7 Z" fill="#ff8a8a"/></marker>');
  parts.push('</defs>');

  const center = (tile: number): [number, number] => {
    const row = Math.floor(tile / cols);
    const col = tile % cols;
    return [PAD + HEX_W / 2 + col * HEX_W + (row % 2 ? HEX_W / 2 : 0), PAD + R + (rows - 1 - row) * 1.5 * R];
  };

  const terrainFill: Record<number, string> = {
    0: '#16191d',
    1: '#241f14',
    3: '#10202b',
    4: '#202329',
    5: '#07080a',
  };

  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const i = row * cols + col;
      const [cx, cy] = center(i);
      const t = state.tiles[i]!;
      const fill = terrainFill[t.terrain] ?? '#16191d';
      const city = t.terrain === 1;
      parts.push(
        `<polygon points="${hexPoints(cx, cy, R - 0.7)}" fill="${fill}" stroke="${city ? '#d4a72c' : 'rgba(255,255,255,.10)'}" stroke-width="${city ? 2 : 1}"/>`,
      );
      const s = t.soldier;
      if (s) {
        const c = OWNER_COLOR[s.owner] ?? '#8b8f96';
        const dash = s.isLinked ? '' : ' stroke-dasharray="4 3"';
        parts.push(
          `<polygon points="${hexPoints(cx, cy, (R - 0.7) * 0.78)}" fill="${c}" fill-opacity="${s.isLinked ? 0.85 : 0.3}" stroke="${c}" stroke-width="1.5"${dash}/>`,
        );
        parts.push(
          `<text x="${cx}" y="${cy}" text-anchor="middle" dominant-baseline="central" font-size="${String(s.strength).length >= 3 ? R * 0.56 : R * 0.78}" font-weight="700" fill="#fff" stroke="#000" stroke-width="0.8" paint-order="stroke">${s.strength}</text>`,
        );
      }
    }
  }

  const seen = new Set<string>();
  for (const intent of step.intents) {
    if (intent.intentType === 'MOVE' || intent.intentType === 'ATTACK') {
      const key = `${intent.intentType}:${intent.from}:${intent.to}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const [x1, y1] = center(intent.from);
      const [x2, y2] = center(intent.to);
      const dx = x2 - x1, dy = y2 - y1;
      const len = Math.hypot(dx, dy) || 1;
      const sx = x1 + (dx / len) * R * 0.75;
      const sy = y1 + (dy / len) * R * 0.75;
      const ex = x2 - (dx / len) * R * 0.85;
      const ey = y2 - (dy / len) * R * 0.85;
      const color = intent.intentType === 'MOVE' ? '#9ad0ff' : '#ff8a8a';
      parts.push(
        `<line x1="${sx.toFixed(1)}" y1="${sy.toFixed(1)}" x2="${ex.toFixed(1)}" y2="${ey.toFixed(1)}" stroke="${color}" stroke-width="1.6" marker-end="url(#arrow-${intent.intentType === 'MOVE' ? 'move' : 'attack'})"/>`,
      );
    } else if (intent.intentType === 'ADD_POINT') {
      const [cx, cy] = center(intent.coordinate);
      parts.push(`<circle cx="${cx}" cy="${cy}" r="${R * 0.62}" fill="none" stroke="#5fc992" stroke-width="2"/>`);
      parts.push(
        `<text x="${cx}" y="${cy + R * 0.95}" text-anchor="middle" font-size="10" fill="#5fc992" font-family="Consolas, monospace">+${intent.amount}</text>`,
      );
    }
  }

  parts.push('</svg>');
  return parts.join('');
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

function renderHtml(
  files: RunFiles,
  target: number,
  steps: TraceStep[],
  labels: LabelEvent[],
  lines: LineEvent[],
): string {
  const chain = steps.map((s) => s.node);
  const targetLabel = labels.find((l) => l.node === target);
  const verdict = targetLabel ? `${targetLabel.st === 2 ? 'confirmed' : 'hypothesis'} ${targetLabel.v === 1 ? '优' : '劣'}` : '未标注';
  const rows: string[] = [];
  for (const step of steps) {
    const isTarget = step.node === target;
    const ms = step.mover == null ? '' : `seat${step.mover} 行动`;
    const pts = step.points;
    const score = Number.isFinite(step.score) ? step.score.toFixed(3) : '—';
    const intents = step.intents.length
      ? step.intents
          .map((i) => `<span class="chip ${i.intentType.toLowerCase()}">${esc(fmtIntent(i, files.meta.map?.columns ?? 9))}</span>`)
          .join('')
      : '<span class="chip muted">（根局面）</span>';
    rows.push(
      `<section class="step${isTarget ? ' target' : ''}">
        <div class="step-h">
          <div><span class="node">node ${step.node}</span><span class="turn">turn ${step.turn}</span>${isTarget ? '<span class="tag">目标</span>' : ''}</div>
          <div class="meta">${esc(ms)} · ${esc(pts)} · score ${score}${step.hashOk ? '' : ' · ⚠ 重放哈希不一致'}</div>
        </div>
        <div class="board-wrap">${svgBoard(step)}</div>
        <div class="intents">${intents}</div>
      </section>`,
    );
  }
  const causal = causalLines(labels, lines, target)
    .map((l) => `<li>${esc(l)}</li>`)
    .join('');
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>枚举回溯 · node ${target}</title>
<style>
:root{--bg:#07080a;--surface:#101113;--surface2:#15171a;--fg:#f4f5f6;--muted:#a0a2a7;--dim:#7c7f85;--border:rgba(255,255,255,.08);--accent:#ff6363;--info:#55b3ff;--ok:#5fc992}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.55 "Segoe UI","Microsoft YaHei","PingFang SC",system-ui,sans-serif}
main{max-width:820px;margin:0 auto;padding:28px 20px 60px}
h1{font:600 22px/1.3 "Bahnschrift","Segoe UI Semibold","Microsoft YaHei",sans-serif;margin:0 0 4px}
.sub{color:var(--dim);font-size:12px;margin-bottom:18px}
.card{background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:16px 18px;margin-bottom:14px}
.card h2{font-size:13px;font-weight:600;margin:0 0 10px;letter-spacing:.02em;color:var(--muted)}
.verdict{font-size:18px;font-weight:600}
.verdict .good{color:var(--ok)} .verdict .bad{color:var(--accent)}
ul{margin:8px 0 0;padding-left:18px;color:var(--muted);font-size:12.5px}
li{margin:3px 0}
.step{background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:14px 16px;margin-bottom:12px}
.step.target{border-color:rgba(255,99,99,.4);box-shadow:0 0 0 1px rgba(255,99,99,.12)}
.step-h{display:flex;justify-content:space-between;gap:12px;align-items:baseline;flex-wrap:wrap;margin-bottom:6px}
.node{font:600 15px/1.4 "Cascadia Mono",Consolas,monospace;letter-spacing:.02em}
.turn{color:var(--dim);font-size:12px;margin-left:10px;font-family:"Cascadia Mono",Consolas,monospace}
.tag{display:inline-block;font-size:12px;padding:1px 7px;border-radius:999px;border:1px solid rgba(255,99,99,.35);color:var(--accent);margin-left:8px}
.meta{color:var(--dim);font-size:12px;font-variant-numeric:tabular-nums}
.board-wrap{display:flex;justify-content:center;padding:6px 0 2px}
.board{width:100%;max-width:520px;height:auto;display:block}
.intents{display:flex;flex-wrap:wrap;gap:5px;margin-top:4px}
.chip{font:12px/1.5 "Cascadia Mono",Consolas,monospace;padding:2px 7px;border-radius:5px;background:var(--surface2);border:1px solid var(--border);color:var(--muted)}
.chip.move{color:#9ad0ff;border-color:rgba(85,179,255,.25)}
.chip.attack{color:#ff8a8a;border-color:rgba(255,107,107,.25)}
.chip.add_point{color:var(--ok);border-color:rgba(95,201,146,.25)}
.chip.muted{color:var(--dim)}
.note{font-size:12px;color:var(--dim);line-height:1.7}
</style>
</head>
<body>
<main>
  <h1>枚举回溯 · node ${target}</h1>
  <div class="sub">${esc(files.meta.run ?? '')} · N=${files.meta.search?.N ?? '?'} · 路径 ${chain.length} 步 · 只读回放</div>
  <section class="card">
    <h2>结论与因果</h2>
    <div class="verdict"><span class="${targetLabel?.v === 1 ? 'good' : 'bad'}">${esc(verdict)}</span>
      <span style="font-size:12px;color:var(--dim);font-weight:400"> · turn ${files.turnOf(target)}</span></div>
    <ul>${causal || '<li>没有找到标签事件</li>'}</ul>
    <div class="note" style="margin-top:10px">箭头：蓝=MOVE，红=ATTACK；绿圈=ADD_POINT；蓝/红实心=连兵，虚线=断兵；金边=据点。棋盘按回合边界重建，每张图是该步走完后的局面。</div>
  </section>
  ${rows.join('\n')}
  <div class="note">共 ${steps.length} 张棋盘。目标局面在最后一张（红框）。</div>
</main>
</body>
</html>`;
}

async function main(): Promise<void> {
  const args = parseArgs();
  const files = new RunFiles(args.runDir);
  const node =
    args.node ??
    (args.turn != null && args.verdict
      ? await findTarget(files, args.turn, args.verdict)
      : (() => {
          throw new Error('需要 <node> 或 --turn + --verdict');
        })());
  if (!Number.isInteger(node) || node < 0 || node >= files.nodeCount) {
    throw new Error(`节点越界：${node}（0…${files.nodeCount - 1}）`);
  }
  const chain = files.chainTo(node);
  const steps = files.replay(chain);
  const { labels, lines } = await collectEvents(files, chain, node);

  console.log(`run ${files.meta.run ?? args.runDir}`);
  console.log(`target node ${node} · turn ${files.turnOf(node)} · chain ${chain.length} 步`);
  for (const l of causalLines(labels, lines, node)) console.log('  ' + l);

  for (const step of steps) {
    console.log(
      `\n== node ${step.node} · turn ${step.turn} · ${step.mover == null ? '根局面' : `seat${step.mover} 行动`} · ${step.points} · score ${step.score.toFixed(3)}${step.hashOk ? '' : ' · 哈希不一致'}`,
    );
    if (step.intents.length) {
      console.log('   ' + step.intents.map((i) => fmtIntent(i, step.state.columns)).join('；'));
    }
    console.log(renderBoard(step.state));
    if (step.state.finished) {
      console.log(`   ** 终局：winningTeam=${step.state.winningTeam}，winners=${JSON.stringify(step.state.winners)} **`);
    }
  }

  if (args.html) {
    fs.mkdirSync(path.dirname(args.html), { recursive: true });
    fs.writeFileSync(args.html, renderHtml(files, node, steps, labels, lines));
    console.log(`\nHTML: ${args.html}`);
  }
}

main().catch((err) => {
  console.error('[trace] 失败：', err instanceof Error ? err.message : err);
  process.exit(1);
});
