// label.ts — 提交人工标注（优 / 劣 / 无法评价），随后继续枚举
// 用法：tsx exhaustive/scripts/label.ts <runDir> <node> <good|bad|unable> [--by=human] [--maxItems=N]
import { LABEL_BAD, LABEL_GOOD, RunStore } from '../lib/store.js';
import { Scheduler } from '../lib/scheduler.js';

function arg(name: string, def: string): string {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : def;
}

const dir = process.argv[2];
const node = Number(process.argv[3]);
const verdict = (process.argv[4] ?? '').toLowerCase();
if (!dir || !Number.isFinite(node) || !['good', 'bad', 'unable'].includes(verdict)) {
  console.error('usage: label.ts <runDir> <node> <good|bad|unable> [--by=human] [--maxItems=N]');
  process.exit(1);
}

const by = arg('by', 'human');
const maxItems = Number(arg('maxItems', 'Infinity'));
const store = RunStore.open(dir);
const sched = new Scheduler(store, store.meta.search, store.meta.search.seed);

if (verdict === 'unable') sched.applyUnable(node, by);
else sched.applyHumanLabel(node, verdict === 'good' ? LABEL_GOOD : LABEL_BAD, by);

const stats = sched.run(maxItems);
store.close();
console.log(`[label] node=${node} verdict=${verdict} by=${by}`);
console.log('[stats]', JSON.stringify(stats));
const pending = sched.pendingRequests();
console.log(`[pending] ${pending.length} 条待标注`);
console.log(`[total] nodes=${store.nodeCount} edges=${store.edgeCount}`);
