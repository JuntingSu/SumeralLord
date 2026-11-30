// exhaustive/scripts/measure-plies.ts — 实测「前 n 回合能产生多少互异局面」（全量枚举单个完整回合，非抽样）
// 用法：tsx exhaustive/scripts/measure-plies.ts <map.json> [--maxPly=2] [--sample3=200]
//
// 术语：一个回合 = 当前行动方从 ACTION 打到 END（可含 MOVE/ATTACK 与加点）。
// 中间状态用「含 hasMovement/counter/turn 的指纹」去重（回合身份只在边界成立）；
// 回合结果用正式 identity（含 points/phase/alive，排除 turn/counter/hasMovement）去重。
import fs from 'node:fs';
import { initState, applyIntent, isFullBreak, neighborsOf } from '@dl/shared';
import type { BoardGeometry, GameState, MapFullData, PlayerIntent } from '@dl/shared';
import { hashKey, hashState } from '../lib/identity.js';

const mapPath = process.argv[2];
if (!mapPath) {
  console.error('usage: exhaustive/scripts/measure-plies.ts <map.json> [--maxPly=2] [--sample3=200]');
  process.exit(1);
}
const arg = (n: string, d: number): number => {
  const hit = process.argv.find((a) => a.startsWith(`--${n}=`));
  return hit ? Number(hit.slice(n.length + 3)) : d;
};
const maxPly = arg('maxPly', 2);
const sample3 = arg('sample3', 200);
const pointsMax = 2048;

const map = JSON.parse(fs.readFileSync(mapPath, 'utf8')) as MapFullData;
const seats = map.player_list.map((p) => p.seat);
const root = initState({
  map,
  seatAssignments: seats.map((s) => ({ seat: s, playerId: 9000 + s, isAI: false })),
  seed: 'ply',
  timeSettings: { stepTime: 60, gameTime: 600, additionalTime: 0 },
}).state;

const geoOf = (s: GameState): BoardGeometry => ({ rows: s.rows, columns: s.columns, cylindrical: s.cylindrical });

function sameTeam(state: GameState, a: number, b: number): boolean {
  if (a < 1 || a > 127 || b < 1 || b > 127) return false;
  const fa = state.forces.find((f) => f.seat === a);
  const fb = state.forces.find((f) => f.seat === b);
  return !!fa && !!fb && fa.team === fb.team;
}

/** 中间状态指纹：含 hasMovement / counter / turn，否则会把不同剩余行动力的局面误并 */
function midKey(s: GameState): string {
  const buf = Buffer.allocUnsafe(1 + s.tiles.length * 5 + 8);
  let o = 0;
  buf[o++] = s.currentSeat & 0xff;
  for (const t of s.tiles) {
    const so = t.soldier;
    if (!so) {
      buf[o++] = 0;
      continue;
    }
    buf[o++] = so.owner & 0xff;
    buf.writeUInt16LE(Math.min(so.strength, 0xffff), o);
    o += 2;
    buf[o++] = (so.isLinked ? 1 : 0) | (so.hasMovement ? 2 : 0);
    buf[o++] = so.counter & 0xff;
  }
  buf[o++] = s.phase === 'ACTION' ? 0 : s.phase === 'ADD_POINT' ? 1 : 2;
  buf.writeUInt16LE(Math.min(s.turn, 0xffff), o);
  o += 2;
  for (const f of s.forces) {
    buf.writeUInt16LE(Math.min(f.points, 0xffff), o);
    o += 2;
  }
  // 快速 64bit 指纹（两路 imul 混合）；只用于本轮去重，碰撞概率可忽略
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < o; i++) {
    const b = buf[i]!;
    h1 = Math.imul(h1 ^ b, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ b, 0x85ebca6b) >>> 0;
    h2 ^= h2 >>> 13;
  }
  return h1.toString(16) + h2.toString(16);
}

function legalIntents(s: GameState): PlayerIntent[] {
  const seat = s.currentSeat;
  const out: PlayerIntent[] = [];
  if (s.phase === 'ACTION') {
    const geo = geoOf(s);
    for (let tile = 0; tile < s.tiles.length; tile++) {
      const so = s.tiles[tile]!.soldier;
      if (!so || so.owner !== seat || !so.hasMovement) continue;
      if (so.isLinked && so.strength === 1) continue;
      for (const nb of neighborsOf(tile, geo)) {
        if (isFullBreak(s.tiles[nb]!.terrain)) continue;
        const t = s.tiles[nb]!.soldier;
        if (t && sameTeam(s, seat, t.owner)) continue;
        out.push({ intentType: 'MOVE', from: tile, to: nb });
      }
    }
  } else if (s.phase === 'ADD_POINT') {
    const points = s.forces.find((f) => f.seat === seat)?.points ?? 0;
    for (let i = 0; i < s.tiles.length; i++) {
      const so = s.tiles[i]!.soldier;
      if (!so || so.owner !== seat || !so.isLinked) continue;
      for (let amount = 1; amount <= points; amount++) out.push({ intentType: 'ADD_POINT', coordinate: i, amount });
    }
  }
  out.push({ intentType: 'SWITCH_PHASE' });
  return out;
}

/** 全量枚举一个完整回合：返回所有互异的回合边界局面 */
function expandTurn(start: GameState): GameState[] {
  const seat = start.currentSeat;
  const seen = new Set<string>([midKey(start)]);
  const done = new Map<string, GameState>();
  const stack: GameState[] = [start];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (cur.finished || cur.currentSeat !== seat) {
      done.set(hashKey(hashState(cur, pointsMax)), cur);
      continue;
    }
    for (const intent of legalIntents(cur)) {
      const r = applyIntent(cur, { actor: { kind: 'PLAYER', seat }, intent });
      if (!r.ok) continue;
      const k = midKey(r.state);
      if (seen.has(k)) continue;
      seen.add(k);
      stack.push(r.state);
    }
  }
  return [...done.values()];
}

const mb = (): string => `${Math.round(process.memoryUsage.rss() / 1048576)}MB`;
let layer = new Map<string, GameState>();
const rootKey = hashKey(hashState(root, pointsMax));
if (layer.has(rootKey)) throw new Error('dup');
let frontier = [root];
const cumulative = new Set<string>();
for (let ply = 1; ply <= maxPly; ply++) {
  const t0 = Date.now();
  const next = new Map<string, GameState>();
  for (const st of frontier) {
    for (const c of expandTurn(st)) next.set(hashKey(hashState(c, pointsMax)), c);
  }
  layer = next;
  for (const k of layer.keys()) cumulative.add(k);
  console.log(
    `ply=${ply} · 本层互异 ${layer.size} · 累计 ${cumulative.size + 1}（含根） · ${Date.now() - t0}ms · ${mb()}`,
  );
  frontier = [...layer.values()];
}

// 第三层：抽样估计每节点子数，外推总量
if (maxPly >= 2 && sample3 > 0) {
  const vals = [...layer.values()];
  const step = Math.max(1, Math.floor(vals.length / sample3));
  const counts: number[] = [];
  const t0 = Date.now();
  for (let i = 0; i < vals.length; i += step) counts.push(expandTurn(vals[i]!).length);
  counts.sort((a, b) => a - b);
  const sum = counts.reduce((a, b) => a + b, 0);
  const avg = sum / counts.length;
  const q = (p: number): number => counts[Math.min(counts.length - 1, Math.floor(p * counts.length))]!;
  console.log(
    `ply=3 估计 · 抽样 ${counts.length}/${vals.length} 节点（每 ${step} 取 1）· 子数 min=${counts[0]} p50=${q(0.5)} p90=${q(0.9)} max=${counts[counts.length - 1]} avg=${avg.toFixed(1)}`,
  );
  console.log(
    `ply=3 外推总量 ≈ ${Math.round(layer.size * avg).toLocaleString()}（上界 ${Math.round(layer.size * q(0.9)).toLocaleString()}，抽样耗时 ${Date.now() - t0}ms）`,
  );
}
