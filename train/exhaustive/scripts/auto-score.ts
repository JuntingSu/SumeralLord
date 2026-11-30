// auto-score.ts — 对现有待标注局面按阈值补做代判（阈值调低后清理本不该提问的局面）
// 用法：tsx exhaustive/scripts/auto-score.ts <runDir> [--high=0.7] [--low=-0.3]
//
// 判定：以「刚走完这回合的一方」为视角打分，score > high → 优，score < low → 劣（confirmed，来源 score）。
// 命中后照常关闭标注请求并沿 ∃/∀ 规则级联。
import { RunStore } from '../lib/store.js';
import { Scheduler } from '../lib/scheduler.js';

function arg(name: string, def: string): string {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : def;
}

const dir = process.argv[2];
if (!dir) {
  console.error('usage: auto-score.ts <runDir> [--high=0.7] [--low=-0.3]');
  process.exit(1);
}
const high = Number(arg('high', '0.7'));
const low = Number(arg('low', '-0.3'));
if (!(high > low)) {
  console.error(`high 必须大于 low：high=${high} low=${low}`);
  process.exit(1);
}

const t0 = Date.now();
const store = RunStore.open(dir);
const params = { ...store.meta.search, autoJudgeHigh: high, autoJudgeLow: low };
const sched = new Scheduler(store, params, params.seed, 1, false);

const before = sched.pendingRequests().length;
const res = sched.autoScorePending(high, low);
const after = sched.pendingRequests().length;
store.close();

console.log(
  `[auto-score] high=${high} low=${low} checked=${res.checked} decided=${res.decided} ` +
    `pending=${before} -> ${after} · ${Date.now() - t0}ms · nodes=${store.nodeCount}`,
);
