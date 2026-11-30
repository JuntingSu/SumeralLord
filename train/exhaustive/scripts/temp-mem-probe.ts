// temp-mem-probe.ts — 诊断：打开一轮 run，看内存到底被什么占着（保留数据 vs V8 余量）
// 用法：tsx --expose-gc exhaustive/scripts/temp-mem-probe.ts <runDir>
import { RunStore } from '../lib/store.js';

const dir = process.argv[2];
if (!dir) {
  console.error('usage: temp-mem-probe.ts <runDir>');
  process.exit(1);
}

const mb = (n: number): string => `${(n / 1048576).toFixed(1)}MB`;
const show = (tag: string): void => {
  const m = process.memoryUsage();
  console.log(`${tag.padEnd(12)} rss=${mb(m.rss)} heapTotal=${mb(m.heapTotal)} heapUsed=${mb(m.heapUsed)} external=${mb(m.external)} arrayBuffers=${mb(m.arrayBuffers)}`);
};

show('before');
const t0 = Date.now();
const store = RunStore.open(dir);
console.log(`open ${Date.now() - t0}ms · nodes=${store.nodeCount} edges=${store.edgeCount} lines=${store.lineCount}`);
show('after-open');

// 各结构的字节量（JS number[] 的 SMI 元素按 4B、非 SMI 按 8B 估；typed array 按真实 byteLength）
const n = store.nodeCount;
const e = store.edgeCount;
const arrB = (a: number[]): number => a.length * (a.some((v) => !Number.isInteger(v) || v > 2 ** 31 - 1 || v < -(2 ** 31)) ? 8 : 4);
const parts: Array<[string, number]> = [
  ['hashes(4/n)', arrB(store.hashes)],
  ['turns', arrB(store.turns)],
  ['batches', arrB(store.batches)],
  ['flags', arrB(store.flags)],
  ['labels', arrB(store.labels)],
  ['labelStates', arrB(store.labelStates)],
  ['labelSrcs', arrB(store.labelSrcs)],
  ['parentOf', arrB(store.parentOf)],
  ['actOff', arrB(store.actOff)],
  ['actLen', arrB(store.actLen)],
  ['edgeParent', arrB(store.edgeParent)],
  ['edgeChild', arrB(store.edgeChild)],
  ['outHead', arrB(store.outHead)],
  ['outNext', arrB(store.outNext)],
  ['inHead', arrB(store.inHead)],
  ['inNext', arrB(store.inNext)],
  ['actions(GrowBuffer)', store.actions.length],
];
let sum = 0;
for (const [k, v] of parts) {
  sum += v;
  console.log(`  ${k.padEnd(20)} ${mb(v)}`);
}
console.log(`  节点/边数组合计      ${mb(sum)}  (${Math.round(sum / n)}B/node)`);
console.log(`  work=${store.work.size} requests=${store.requests.size}`);

if (global.gc) {
  global.gc();
  show('after-gc');
}

// --rounds=N：再跑 N 个工作项，看 RSS 涨多少、gc 之后能回收多少
const roundsArg = process.argv.find((a) => a.startsWith('--rounds='));
if (roundsArg) {
  const rounds = Number(roundsArg.slice(9));
  const { Scheduler } = await import('../lib/scheduler.js');
  const sched = new Scheduler(store, { ...store.meta.search }, store.meta.search.seed, 1, false);
  sched.run(rounds);
  store.flush();
  show(`after-${rounds}r`);
  if (global.gc) {
    global.gc();
    global.gc();
    show('gc-after-run');
  }
  console.log(`lines=${store.lineCount} nodes=${store.nodeCount}`);
  store.close();
  process.exit(0);
}

const m = process.memoryUsage();
console.log(`\nRSS ${mb(m.rss)}：保留数据约 ${mb(sum)}（${Math.round((sum / m.rss) * 100)}%），其余是 V8 堆余量/碎片`);
store.close();
void n;
void e;
