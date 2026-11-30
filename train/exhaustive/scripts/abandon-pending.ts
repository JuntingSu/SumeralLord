// abandon-pending.ts — 把当前所有「待标注」局面批量标为未定义（unable），清空人工队列
// 用法：tsx exhaustive/scripts/abandon-pending.ts <runDir> [--by=bulk] [--dry]
//
// 语义与工作台的「无法评价」一致：局面标 abandoned，永久废弃，不再作为工作项。
// 可以在枚举器（--watch）运行期间执行：写的是 unable 事件，枚举器下次重开即吸收。
import { RunStore } from '../lib/store.js';
import { Scheduler } from '../lib/scheduler.js';

function arg(name: string, def: string): string {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : def;
}

const dir = process.argv[2];
if (!dir) {
  console.error('usage: abandon-pending.ts <runDir> [--by=bulk] [--dry]');
  process.exit(1);
}
const by = arg('by', 'bulk');
const dry = process.argv.includes('--dry');

const store = RunStore.open(dir);
const sched = new Scheduler(store, { ...store.meta.search }, store.meta.search.seed);
const nodes = sched.pendingRequests().map((p) => p.node);

if (dry) {
  console.log(`[dry] 待标注 ${nodes.length} 条，未写入`);
  store.close();
  process.exit(0);
}

for (const node of nodes) sched.applyUnable(node, by);
store.flush();
const rest = sched.pendingRequests().length;
store.close();
console.log(`[abandon] ${nodes.length} 条 → 未定义（by=${by}），剩余待标注 ${rest}`);
