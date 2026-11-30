// growbuf.ts — 可增长的字节缓冲（actions.bin 的内存镜像）
export class GrowBuffer {
  private buf: Buffer;
  private len = 0;

  constructor(initial = 1 << 16) {
    this.buf = Buffer.allocUnsafe(initial);
  }

  static from(data: Buffer): GrowBuffer {
    const g = new GrowBuffer(Math.max(1 << 16, data.length));
    data.copy(g.buf, 0);
    g.len = data.length;
    return g;
  }

  get length(): number {
    return this.len;
  }

  append(data: Buffer): number {
    const off = this.len;
    this.ensure(this.len + data.length);
    data.copy(this.buf, off);
    this.len += data.length;
    return off;
  }

  read(off: number, count: number): Buffer {
    return this.buf.subarray(off, off + count);
  }

  private ensure(need: number): void {
    if (need <= this.buf.length) return;
    let cap = this.buf.length;
    while (cap < need) cap <<= 1;
    const next = Buffer.allocUnsafe(cap);
    this.buf.copy(next, 0, 0, this.len);
    this.buf = next;
  }
}
