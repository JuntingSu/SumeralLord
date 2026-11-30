// 临时诊断：在同一批真实 ACTION 阶段上，用同一个 continuation 估价器比较
// "planner 的计划" 与 "v1 日志里的原计划"。只做推理，不做训练。
// 用法: npx tsx action-planner/scripts/temp-diag-plan-quality.ts <logsDir> <model.onnx> <maxGames> <maxPhases>
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { extractActionPhasesFromText } from '../lib/replay.js';
import { OnnxActionPolicy } from '../lib/onnx-policy.js';
import { planAction } from '../lib/search.js';
import { replayActionPlan } from '../lib/reducer.js';
import { AllocationPotentialEvaluator } from '../lib/value.js';

const input = process.argv[2];
const modelFile = process.argv[3];
const maxGames = Number(process.argv[4] ?? 3);
const maxPhases = Number(process.argv[5] ?? 200);
const outFile = process.argv[6] ?? '../temp/action-planner-diag/plan-quality-rows.jsonl';
const applyBudget = Number(process.argv[7] ?? 800);
const completeAfterBudget = process.argv[8] === '1';
const policyMode = (process.argv[9] ?? 'onnx') as 'onnx' | 'canonical';
if (!input || !modelFile) throw new Error('usage: tsx temp-diag-plan-quality.ts <logsDir> <model.onnx> [maxGames] [maxPhases] [out.jsonl]');

const policy = await OnnxActionPolicy.load(modelFile);
const evaluator = new AllocationPotentialEvaluator({ maxPlans: 32 });
const files = readdirSync(input).filter((name) => /^game-.*\.jsonl$/.test(name)).sort().slice(0, maxGames);
const arms: Array<'features' | 'continuation' | 'learned'> = policyMode === 'onnx'
  ? ['features', 'continuation', 'learned']
  : ['features', 'continuation'];
const rows: string[] = [];
const stats = Object.fromEntries(arms.map((arm) => [arm, {
  phases: 0, plannerWin: 0, tie: 0, plannerLoss: 0, deltaSum: 0,
  longer: 0, shorter: 0, sameLength: 0, incomplete: 0, plannerIntents: 0, humanIntents: 0,
}]));

for (const file of files) {
  const examples = extractActionPhasesFromText(readFileSync(path.join(input, file), 'utf8')) ?? [];
  for (const example of examples) {
    if (example.rawIntents.length === 0) continue;
    if (stats.features.phases >= maxPhases) break;
    const human = replayActionPlan(example.startState, example.seat, example.rawIntents);
    if (!human.ok) continue;
    const humanValue = evaluator.evaluate(human.state, example.seat).scalarValue;
    for (const arm of arms) {
      const planned = await planAction(example.startState, {
        mode: 'beam',
        beamWidth: 4,
        policy: policyMode === 'onnx' ? (observation) => policy.choose(observation) : undefined,
        continuation: arm === 'continuation' ? evaluator : undefined,
        valueBatch: arm === 'learned' ? (states, seat) => policy.values(states, seat) : undefined,
        frontierValue: arm,
        budget: { maxDepth: 100, maxNodes: 200, maxApplyCalls: applyBudget },
        completeAfterBudget,
      });
      const plannerValue = evaluator.evaluate(planned.terminalState, example.seat).scalarValue;
      const delta = plannerValue - humanValue;
      const s = stats[arm];
      s.phases++;
      s.deltaSum += delta;
      s.plannerIntents += planned.intents.length;
      s.humanIntents += example.rawIntents.length;
      if (delta > 1e-6) s.plannerWin++;
      else if (delta < -1e-6) s.plannerLoss++;
      else s.tie++;
      if (planned.intents.length > example.rawIntents.length) s.longer++;
      else if (planned.intents.length < example.rawIntents.length) s.shorter++;
      else s.sameLength++;
      if (!planned.diagnostics.searchComplete) s.incomplete++;
      rows.push(JSON.stringify({
        game: file, phase: example.phaseIndex, arm, policyMode,
        humanValue, plannerValue, delta,
        humanFinished: human.state.finished, plannerFinished: planned.terminalState.finished,
        humanIntents: example.rawIntents.length, plannerIntents: planned.intents.length,
        complete: planned.diagnostics.searchComplete,
        endedMidPhase: !planned.terminalState.finished
          && planned.terminalState.phase === 'ACTION'
          && planned.terminalState.currentSeat === example.seat,
      }));
    }
  }
}
writeFileSync(outFile, `${rows.join('\n')}\n`);
for (const arm of arms) {
  const s = stats[arm];
  console.log(JSON.stringify({
    arm,
    phases: s.phases,
    plannerBetter: s.plannerWin,
    tie: s.tie,
    plannerWorse: s.plannerLoss,
    meanDelta: s.deltaSum / Math.max(1, s.phases),
    longer: s.longer,
    shorter: s.shorter,
    sameLength: s.sameLength,
    incomplete: s.incomplete,
    avgPlannerIntents: s.plannerIntents / Math.max(1, s.phases),
    avgHumanIntents: s.humanIntents / Math.max(1, s.phases),
  }));
}
