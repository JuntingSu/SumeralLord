// pending.ts — 列出待人工标注的局面（无界面，仅文本）
// 用法：tsx exhaustive/scripts/pending.ts <runDir>
import { RunStore } from '../lib/store.js';
import { perspectiveOf } from '../lib/identity.js';
import { heuristicScore, totalStrength } from '../lib/score.js';

const dir = process.argv[2];
if (!dir) {
  console.error('usage: pending.ts <runDir>');
  process.exit(1);
}

const store = RunStore.open(dir);
const rows: Array<{ node: number; turn: number }> = [];
for (const [node, st] of store.requests) if (st === 'pending') rows.push({ node, turn: store.turns[node]! });
rows.sort((a, b) => a.turn - b.turn || a.node - b.node);

console.log(`[pending] ${rows.length} 条`);
for (const { node } of rows) {
  const s = store.stateOf(node);
  const mover = perspectiveOf(s);
  const opp = s.forces.find((f) => f.seat !== mover)!;
  const me = s.forces.find((f) => f.seat === mover)!;
  console.log(
    `node=${node} turn=${s.turn} key=${store.keyOf(node)} | ` +
      `seat${mover} 的回合操作结束时 | 兵力 ${totalStrength(s, mover)}:${totalStrength(s, opp.seat)} | ` +
      `点数 ${me.points}:${opp.points} | 打分 ${heuristicScore(s, mover).toFixed(3)}`,
  );
}
