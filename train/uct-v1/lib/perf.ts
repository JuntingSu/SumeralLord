// perf.ts — 轻量计时插桩（默认关闭；开启后按名字累计纳秒）
const nowNs = (): number => Number(process.hrtime.bigint());

export const perf = {
  on: false,
  acc: new Map<string, number>(),
  calls: new Map<string, number>(),
  reset(): void {
    this.acc.clear();
    this.calls.clear();
  },
  add(name: string, ns: number): void {
    this.acc.set(name, (this.acc.get(name) ?? 0) + ns);
    this.calls.set(name, (this.calls.get(name) ?? 0) + 1);
  },
  report(): Array<{ name: string; ms: number; calls: number; usPerCall: number }> {
    const out: Array<{ name: string; ms: number; calls: number; usPerCall: number }> = [];
    for (const [name, ns] of this.acc) {
      const calls = this.calls.get(name) ?? 0;
      out.push({ name, ms: ns / 1e6, calls, usPerCall: calls ? ns / 1e3 / calls : 0 });
    }
    return out.sort((a, b) => b.ms - a.ms);
  },
};

export function tStart(): number {
  return perf.on ? nowNs() : 0;
}

export function tEnd(name: string, start: number): void {
  if (perf.on && start) perf.add(name, nowNs() - start);
}
