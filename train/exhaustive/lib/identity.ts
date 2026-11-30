// identity.ts — 局面身份（设计文档 §3）
// 身份要素：每格 (owner, strength, isLinked) + currentSeat + phase + alive + points
// 明确排除：turn / hasMovement / counter / seed / timeSettings / 玩家元数据
// 只在回合边界成立（phase ∈ {ACTION, ADD_POINT}），算键前必须断言。
import { createHash } from 'node:crypto';
import type { GameState } from '@dl/shared';

export type Hash128 = readonly [number, number, number, number];

export const IDENTITY_VERSION = 1;

export function hashKey(h: Hash128): string {
  const parts: string[] = [];
  for (const v of h) parts.push(v.toString(16).padStart(8, '0'));
  return parts.join('');
}

export function hashFromKey(key: string): Hash128 {
  if (key.length !== 32) throw new Error(`hash key 长度应为 32，实际 ${key.length}`);
  return [
    parseInt(key.slice(0, 8), 16) >>> 0,
    parseInt(key.slice(8, 16), 16) >>> 0,
    parseInt(key.slice(16, 24), 16) >>> 0,
    parseInt(key.slice(24, 32), 16) >>> 0,
  ];
}

/** 1v1：对手座席 */
export function opponentOf(state: GameState, seat: number): number {
  const seats = [...new Set(state.forces.filter((f) => f.exists).map((f) => f.seat))].sort((a, b) => a - b);
  const other = seats.find((s) => s !== seat);
  if (other === undefined) throw new Error(`找不到 ${seat} 的对手座席`);
  return other;
}

/** 该局面的「上一位行动方」= 给出入边走法的势力（身份视角的默认参照） */
export function moverOf(state: GameState): number {
  return opponentOf(state, state.currentSeat);
}

/** 标签视角：终局时由「走出终局的那一方」承担（此时 currentSeat 就是行动方） */
export function perspectiveOf(state: GameState): number {
  return state.finished ? state.currentSeat : opponentOf(state, state.currentSeat);
}

export function assertBoundary(state: GameState): void {
  if (state.finished) return;
  if (state.phase !== 'ACTION' && state.phase !== 'ADD_POINT') {
    throw new Error(`局面身份只定义在回合边界，当前 phase=${state.phase}`);
  }
}

/** 规格化投影（canonical bytes）。地形由地图固定，不进投影。 */
export function encodeCanonical(state: GameState, pointsMax: number): Buffer {
  assertBoundary(state);
  const seats = [...new Set(state.forces.filter((f) => f.exists).map((f) => f.seat))].sort((a, b) => a - b);
  if (seats.length !== 2) throw new Error(`只支持 1v1，实际 ${seats.length} 个存在势力`);

  const tiles = state.tiles;
  const tileCount = tiles.length;
  const maskBytes = (tileCount + 7) >> 3;

  let count = 0;
  for (const t of tiles) if (t.soldier) count++;

  // header(7) + mask(maskBytes) + count * 4
  const buf = Buffer.allocUnsafe(7 + maskBytes + count * 4);
  let off = 0;
  buf[off++] = IDENTITY_VERSION;
  const f0 = state.forces.find((f) => f.seat === seats[0])!;
  const f1 = state.forces.find((f) => f.seat === seats[1])!;
  let flags = 0;
  if (f0.alive) flags |= 1;
  if (f1.alive) flags |= 2;
  if (state.phase === 'ADD_POINT') flags |= 4;
  if (state.finished) flags |= 8;
  buf[off++] = flags;
  buf[off++] = state.currentSeat & 0xff;
  const p0 = f0.points;
  const p1 = f1.points;
  if (p0 < 0 || p0 > pointsMax || p1 < 0 || p1 > pointsMax) {
    throw new Error(`可支配点数超出上限 ${pointsMax}：${p0}/${p1}`);
  }
  buf.writeUInt16LE(p0, off);
  off += 2;
  buf.writeUInt16LE(p1, off);
  off += 2;

  const maskStart = off;
  buf.fill(0, maskStart, maskStart + maskBytes); // allocUnsafe：必须清零，否则哈希不稳定
  off += maskBytes;

  for (let i = 0; i < tileCount; i++) {
    const s = tiles[i].soldier;
    if (!s) continue;
    buf[maskStart + (i >> 3)]! |= 1 << (i & 7);
    if (s.strength > 0xffff) throw new Error(`兵力超出 u16：${s.strength}`);
    buf[off++] = s.owner & 0xff;
    buf.writeUInt16LE(s.strength, off);
    off += 2;
    buf[off++] = s.isLinked ? 1 : 0;
  }
  if (off !== buf.length) throw new Error(`投影长度不一致：${off} != ${buf.length}`);
  return buf;
}

const sha = (data: Buffer): Buffer => createHash('sha256').update(data).digest();

/** 128 bit 内容哈希（sha256 截断） */
export function hashBytes(bytes: Buffer): Hash128 {
  const d = sha(bytes);
  return [d.readUInt32LE(0), d.readUInt32LE(4), d.readUInt32LE(8), d.readUInt32LE(12)];
}

export function hashState(state: GameState, pointsMax: number): Hash128 {
  return hashBytes(encodeCanonical(state, pointsMax));
}
