import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { extractActionPhasesFromText } from '../lib/replay.js';
import { OnnxActionPolicy } from '../lib/onnx-policy.js';
import { planAction } from '../lib/search.js';
import { isActionTerminal } from '../lib/reducer.js';

const logDir = process.argv[2];
const modelFile = process.argv[3];
const limit = Number(process.argv[4] ?? 5);
if (!logDir || !modelFile) throw new Error('usage: tsx inspect-incomplete.ts <logsDir> <model.onnx> [limit]');
const policy = await OnnxActionPolicy.load(modelFile);
let found = 0;
for (const file of readdirSync(logDir).filter((name) => /^game-.*\.jsonl$/.test(name)).sort().slice(0, 100)) {
  const examples = extractActionPhasesFromText(readFileSync(path.join(logDir, file), 'utf8')) ?? [];
  for (const example of examples) {
    const result = await planAction(example.startState, {
      mode: 'first-valid',
      policy: (observation) => policy.choose(observation),
      budget: { maxDepth: 200, maxApplyCalls: 250 },
    });
    if (!result.diagnostics.searchComplete || !isActionTerminal(result.terminalState, example.seat)) {
      process.stdout.write(JSON.stringify({
        game: file,
        phaseIndex: example.phaseIndex,
        oldLength: example.rawIntents.length,
        newLength: result.intents.length,
        finalPhase: result.terminalState.phase,
        finished: result.terminalState.finished,
        terminalReason: result.terminalReason,
        diagnostics: result.diagnostics,
      }) + '\n');
      found++;
      if (found >= limit) process.exit(0);
    }
  }
}
