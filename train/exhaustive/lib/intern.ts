// intern.ts — hash → u64 编号的开放寻址表（设计文档 §7.7）
// 用类型化数组而非 Map：10⁷ 规模下 Map<string,number> 会吃掉 2~3 GB。
import type { Hash128 } from './identity.js';

export class HashIntern {
  private cap: number;
  private mask: number;
  private used: Uint8Array;
  private keys: Uint32Array; // 4 lanes per slot
  private vals: Uint32Array;
  private count = 0;

  constructor(initialCapacity = 1 << 12) {
    let cap = 1;
    while (cap < initialCapacity) cap <<= 1;
    this.cap = cap;
    this.mask = cap - 1;
    this.used = new Uint8Array(cap);
    this.keys = new Uint32Array(cap * 4);
    this.vals = new Uint32Array(cap);
  }

  get size(): number {
    return this.count;
  }

  private slot(h: Hash128): number {
    // 用 4 lane 混合出起始槽位
    let x = h[0] ^ h[1];
    x = Math.imul(x ^ (x >>> 16), 0x7feb352d) >>> 0;
    x ^= h[2];
    x = Math.imul(x ^ (x >>> 15), 0x846ca68b) >>> 0;
    x ^= h[3];
    return x & this.mask;
  }

  get(h: Hash128): number {
    let i = this.slot(h);
    for (;;) {
      if (!this.used[i]) return -1;
      const k = i * 4;
      if (
        this.keys[k] === h[0] &&
        this.keys[k + 1] === h[1] &&
        this.keys[k + 2] === h[2] &&
        this.keys[k + 3] === h[3]
      ) {
        return this.vals[i]!;
      }
      i = (i + 1) & this.mask;
    }
  }

  set(h: Hash128, id: number): void {
    if ((this.count + 1) * 10 >= this.cap * 7) this.grow();
    let i = this.slot(h);
    for (;;) {
      if (!this.used[i]) {
        this.used[i] = 1;
        const k = i * 4;
        this.keys[k] = h[0];
        this.keys[k + 1] = h[1];
        this.keys[k + 2] = h[2];
        this.keys[k + 3] = h[3];
        this.vals[i] = id;
        this.count++;
        return;
      }
      const k = i * 4;
      if (
        this.keys[k] === h[0] &&
        this.keys[k + 1] === h[1] &&
        this.keys[k + 2] === h[2] &&
        this.keys[k + 3] === h[3]
      ) {
        this.vals[i] = id;
        return;
      }
      i = (i + 1) & this.mask;
    }
  }

  private grow(): void {
    const oldUsed = this.used;
    const oldKeys = this.keys;
    const oldVals = this.vals;
    const oldCap = this.cap;
    this.cap <<= 1;
    this.mask = this.cap - 1;
    this.used = new Uint8Array(this.cap);
    this.keys = new Uint32Array(this.cap * 4);
    this.vals = new Uint32Array(this.cap);
    this.count = 0;
    for (let i = 0; i < oldCap; i++) {
      if (!oldUsed[i]) continue;
      const k = i * 4;
      this.set([oldKeys[k]!, oldKeys[k + 1]!, oldKeys[k + 2]!, oldKeys[k + 3]!], oldVals[i]!);
    }
  }
}
