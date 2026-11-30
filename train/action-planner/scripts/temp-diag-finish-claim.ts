// 临时诊断：核查 planner 声称 finished 的单个阶段，打印 human/planner 终局字段。
// 用法: npx tsx action-planner/scripts/temp-diag-finish-claim.ts <log.jsonl> <model.onnx> <phaseIndex>
import { readFileSync } from 'node:fs';
import { extractActionPhasesFromText } from '../lib/replay.js';
import { OnnxActionPolicy } from '../lib/onnx-policy.js';
import { planAction } from '../lib/search.js';
import { replayActionPlan } from '../lib/reducer.js';
import { AllocationPotentialEvaluator } from '../lib/value.js';

const logFile = process.argv[2];
const modelFile = process.argv[3];
const phaseIndex = Number(process.argv[4]);
if (!logFile || !modelFile) throw new Error('usage: tsx temp-diag-finish-claim.ts <log.jsonl> <model.onnx> <phaseIndex>');
const examples = extractActionPhasesFromText(readFileSync(logFile, 'utf8'));
const example = examples?.find((item) => item.phaseIndex === phaseIndex);
if (!example) throw new Error(`phase ${phaseIndex} not found`);
const policy = await OnnxActionPolicy.load(modelFile);
const evaluator = new AllocationPotentialEvaluator({ maxPlans: 32 });

const forceSummary = (state: typeof example.startState, seat: number) =>
  state.forces.filter((force) => force.exists).map((force) => `${force.seat}:team${force.team}:alive${force.alive}:pts${force.points}`).join(' ');

console.log('start seat=%d turn=%d phase=%s finished=%s winningTeam=%s | %s',
  example.startState.currentSeat, example.startState.turn, example.startState.phase,
  example.startState.finished, example.startState.winningTeam, forceSummary(example.startState, example.seat));
console.log('human intents=%j', example.rawIntents);
const human = replayActionPlan(example.startState, example.seat, example.rawIntents);
console.log('human replay ok=%s finished=%s winningTeam=%s phase=%s seat=%d | %s',
  human.ok, human.ok ? human.state.finished : '-', human.ok ? human.state.winningTeam : '-',
  human.ok ? human.state.phase : '-', human.ok ? human.state.currentSeat : '-',
  human.ok ? forceSummary(human.state, example.seat) : '-');

for (const arm of ['features', 'continuation'] as const) {
  const planned = await planAction(example.startState, {
    mode: 'beam', beamWidth: 4,
    policy: (observation) => policy.choose(observation),
    continuation: arm === 'continuation' ? evaluator : undefined,
    frontierValue: arm,
    budget: { maxDepth: 100, maxNodes: 200, maxApplyCalls: 800 },
  });
  const s = planned.terminalState;
  console.log('[%s] intents=%j reason=%s', arm, planned.intents, planned.terminalReason);
  console.log('  terminal finished=%s winningTeam=%s phase=%s seat=%d | %s',
    s.finished, s.winningTeam, s.phase, s.currentSeat, forceSummary(s, example.seat));
  console.log('  eval value=%s features.finished=%s', evaluator.evaluate(s, example.seat).scalarValue, evaluator.evaluate(s, example.seat).features.terminal);
}
