// 临时诊断：在真实 ACTION 局面上跑 beam+策略，统计有效搜索深度/预算是否成为约束。
// 用法: npx tsx action-planner/scripts/temp-diag-depth.ts <log.jsonl> <model.onnx> <maxPhases>
import { readFileSync } from 'node:fs';
import { extractActionPhasesFromText } from '../lib/replay.js';
import { OnnxActionPolicy } from '../lib/onnx-policy.js';
import { planAction } from '../lib/search.js';
import { AllocationPotentialEvaluator } from '../lib/value.js';

const logFile = process.argv[2];
const modelFile = process.argv[3];
const maxPhases = Number(process.argv[4] ?? 6);
const applyBudget = Number(process.argv[5] ?? 800);
const terminalMode = process.argv[6] === 'learned' ? 'learned' : 'heuristic';
if (!logFile || !modelFile) throw new Error('usage: tsx temp-diag-depth.ts <log.jsonl> <model.onnx> [maxPhases] [applyBudget] [learned]');
const examples = extractActionPhasesFromText(readFileSync(logFile, 'utf8'));
if (!examples) throw new Error(`cannot parse ${logFile}`);
const policy = await OnnxActionPolicy.load(modelFile);
const continuation = new AllocationPotentialEvaluator({ maxPlans: 32 });

for (const example of examples.slice(0, maxPhases)) {
  for (const frontierValue of ['features', 'continuation'] as const) {
    const result = await planAction(example.startState, {
      mode: 'beam',
      beamWidth: 4,
      policy: (observation) => policy.choose(observation),
      continuation: frontierValue === 'continuation' ? continuation : undefined,
      frontierValue,
      terminalSelection: terminalMode,
      valueBatch: terminalMode === 'learned' ? (states, seat) => policy.values(states, seat) : undefined,
      budget: { maxDepth: 100, maxNodes: 200, maxApplyCalls: applyBudget },
    });
    const d = result.diagnostics;
    console.log('phase=%d human=%d mode=%s intents=%d depth=%d nodes=%d applies=%d leaves=%d complete=%s exhausted=%s %dms',
      example.phaseIndex, example.rawIntents.length, frontierValue, result.intents.length, d.maxDepth,
      d.nodesExpanded, d.applyCalls, d.leafEvaluations, d.searchComplete, d.budgetExhausted, d.elapsedMs);
  }
}
