import { describe, expect, it } from 'vitest';
import { TERRAIN } from '@dl/shared';
import { encodeCanonical, hashKey, hashState } from '../lib/identity.js';
import { rowState, soldier } from './helpers.js';

const P = TERRAIN.PLAIN;
const C = TERRAIN.CITY;

function base() {
  return rowState(
    [
      { terrain: C, soldier: soldier(1, 3, true) },
      { terrain: P, soldier: soldier(2, 2, false) },
      { terrain: P },
    ],
    { points: [4, 2] },
  );
}

describe('局面身份', () => {
  it('同局面同哈希，且键为 32 位十六进制', () => {
    const s = base();
    const h = hashState(s, 1024);
    expect(hashState(base(), 1024)).toEqual(h);
    expect(hashKey(h)).toMatch(/^[0-9a-f]{32}$/);
  });

  it('turn 不进身份', () => {
    const a = base();
    const b = { ...base(), turn: 17 };
    expect(hashState(b, 1024)).toEqual(hashState(a, 1024));
  });

  it('hasMovement / counter 不进身份', () => {
    const a = base();
    const b = structuredClone(a);
    for (const t of b.tiles) {
      if (!t.soldier) continue;
      t.soldier.hasMovement = !t.soldier.hasMovement;
      t.soldier.counter = t.soldier.counter === 0 ? 1 : 0;
    }
    expect(hashState(b, 1024)).toEqual(hashState(a, 1024));
  });

  it('points 进身份', () => {
    const a = base();
    const b = base();
    b.forces[0]!.points += 1;
    expect(hashState(b, 1024)).not.toEqual(hashState(a, 1024));
  });

  it('连断进身份', () => {
    const a = base();
    const b = structuredClone(a);
    b.tiles[1]!.soldier!.isLinked = true;
    expect(hashState(b, 1024)).not.toEqual(hashState(a, 1024));
  });

  it('phase 与 currentSeat 进身份', () => {
    const a = base();
    const p = { ...structuredClone(a), phase: 'ADD_POINT' as const };
    const c = { ...structuredClone(a), currentSeat: 2 };
    expect(hashState(p, 1024)).not.toEqual(hashState(a, 1024));
    expect(hashState(c, 1024)).not.toEqual(hashState(a, 1024));
  });

  it('points 超过上限时报错而非截断', () => {
    const s = base();
    s.forces[0]!.points = 1025;
    expect(() => encodeCanonical(s, 1024)).toThrow();
  });

  it('多次编码的哈希稳定（不受内存复用影响）', () => {
    const s = base();
    const h1 = hashState(s, 1024);
    for (let i = 0; i < 200; i++) {
      const junk = Buffer.allocUnsafe(256);
      junk.fill((i * 37) & 0xff);
    }
    const h2 = hashState(s, 1024);
    expect(h2).toEqual(h1);
  });

  it('非回合边界时报错', () => {
    const s = { ...base(), phase: 'PREPARE' as const };
    expect(() => encodeCanonical(s, 1024)).toThrow();
  });
});
