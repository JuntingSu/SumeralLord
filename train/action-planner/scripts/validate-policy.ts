import { readFileSync } from 'node:fs';
import { extractActionPhasesFromText } from '../lib/replay.js';
import { OnnxActionPolicy } from '../lib/onnx-policy.js';
import { planAction } from '../lib/search.js';
import { exactStateKey } from '../lib/state-key.js';

const logFile = process.argv[2];
const modelFile = process.argv[3];
if (!logFile || !modelFile) throw new Error('usage: tsx validate-policy.ts <log.jsonl> <model.onnx>');
const examples = extractActionPhasesFromText(readFileSync(logFile, 'utf8'));
if (!examples) throw new Error(`cannot parse ${logFile}`);
const policy = await OnnxActionPolicy.load(modelFile);
let complete = 0;
let rejected = 0;
let intents = 0;
let phases = 0;
let depthSum = 0;
for (const example of examples.slice(0, 20)) {
  const result = await planAction(example.startState, {
    mode: 'first-valid',
    policy: (observation) => policy.choose(observation),
    budget: { maxDepth: 200, maxApplyCalls: 250 },
  });
  phases++;
  intents += result.intents.length;
  depthSum += result.intents.length;
  if (result.diagnostics.searchComplete && result.terminalState.phase !== 'ACTION') complete++;
  const replayKey = exactStateKey(result.terminalState);
  if (!replayKey) rejected++;
  if (result.diagnostics.rejectedCandidates > 0) rejected += result.diagnostics.rejectedCandidates;
}
process.stdout.write(JSON.stringify({
  logFile,
  modelFile,
  phases,
  complete,
  completeRate: complete / Math.max(1, phases),
  intents,
  avgIntents: intents / Math.max(1, phases),
  rejected,
  avgDepth: depthSum / Math.max(1, phases),
}) + '\n');
