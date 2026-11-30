// 临时：验证 ONNX value 批量推理（与策略同模型）在真实 ACTION 状态上的输出。
// 用法: npx tsx action-planner/scripts/temp-diag-values.ts <log.jsonl> <model.onnx> [n]
import { readFileSync } from 'node:fs';
import { extractActionPhasesFromText } from '../lib/replay.js';
import { OnnxActionPolicy } from '../lib/onnx-policy.js';

const logFile = process.argv[2];
const modelFile = process.argv[3];
const limit = Number(process.argv[4] ?? 5);
if (!logFile || !modelFile) throw new Error('usage: tsx temp-diag-values.ts <log.jsonl> <model.onnx> [n]');
const examples = extractActionPhasesFromText(readFileSync(logFile, 'utf8')) ?? [];
const policy = await OnnxActionPolicy.load(modelFile);
for (const example of examples.slice(0, limit)) {
  const seat = example.seat;
  const states = [example.startState, example.endState];
  const values = await policy.values(states, seat);
  console.log('phase=%d seat=%d turn=%d startValue=%s endValue=%s',
    example.phaseIndex, seat, example.turn,
    values[0]?.toFixed(4), values[1]?.toFixed(4));
}
