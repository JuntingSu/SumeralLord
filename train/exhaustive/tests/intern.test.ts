import { describe, expect, it } from 'vitest';
import { HashIntern } from '../lib/intern.js';
import { mulberry32 } from '../lib/rng.js';
import type { Hash128 } from '../lib/identity.js';

describe('hash→id 侧表', () => {
  it('插入后全部可查，缺失返回 -1', () => {
    const rng = mulberry32(11);
    const t = new HashIntern(16);
    const keys: Hash128[] = [];
    for (let i = 0; i < 5000; i++) {
      const h: Hash128 = [
        Math.floor(rng() * 2 ** 32) >>> 0,
        Math.floor(rng() * 2 ** 32) >>> 0,
        Math.floor(rng() * 2 ** 32) >>> 0,
        Math.floor(rng() * 2 ** 32) >>> 0,
      ];
      keys.push(h);
      t.set(h, i);
    }
    expect(t.size).toBe(5000);
    for (let i = 0; i < keys.length; i++) expect(t.get(keys[i]!)).toBe(i);
    expect(t.get([1, 2, 3, 4])).toBe(-1);
  });

  it('重复插入同一 hash 覆盖 id', () => {
    const t = new HashIntern(8);
    t.set([9, 9, 9, 9], 1);
    t.set([9, 9, 9, 9], 2);
    expect(t.size).toBe(1);
    expect(t.get([9, 9, 9, 9])).toBe(2);
  });
});
