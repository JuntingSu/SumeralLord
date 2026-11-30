import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { extractActionPhasesFromText } from '../lib/replay.js';
import { OnnxActionPolicy } from '../lib/onnx-policy.js';
import { planAction } from '../lib/search.js';
import { isActionTerminal } from '../lib/reducer.js';

const input = process.argv[2];
const modelFile = process.argv[3];
const maxGames = Number(process.argv[4] ?? 20);
if (!input || !modelFile) throw new Error('usage: tsx validate-batch.ts <logsDir|file> <model.onnx> [maxGames]');
const files = statSync(input).isDirectory()
  ? readdirSync(input).filter((name) => /^game-.*\.jsonl$/.test(name)).sort().slice(0, maxGames).map((name) => path.join(input, name))
  : [input];
const policy = await OnnxActionPolicy.load(modelFile);
let phases = 0;
let complete = 0;
let rejected = 0;
let budget = 0;
let totalIntents = 0;
let totalPrefixMatches = 0;
let totalPrefixCount = 0;
let totalOldIntents = 0;
const reasonCount = new Map<string, number>();
for (const file of files) {
  const examples = extractActionPhasesFromText(readFileSync(file, 'utf8')) ?? [];
  for (const example of examples) {
    const result = await planAction(example.startState, {
      mode: 'first-valid',
      policy: (observation) => policy.choose(observation),
      budget: { maxDepth: 200, maxApplyCalls: 250 },
    });
    phases++;
    totalIntents += result.intents.length;
    totalOldIntents += example.rawIntents.length;
    const matched = result.intents.reduce((n, intent, i) => {
      const old = example.rawIntents[i];
      if (!old || JSON.stringify(intent) !== JSON.stringify(old)) return n;
      return n + 1;
    }, 0);
    totalPrefixMatches += matched;
    totalPrefixCount += Math.min(result.intents.length, example.rawIntents.length);
    if (isActionTerminal(result.terminalState, example.seat) && result.diagnostics.searchComplete) complete++;
    if (result.diagnostics.rejectedCandidates > 0) rejected += result.diagnostics.rejectedCandidates;
    if (result.diagnostics.budgetExhausted) budget++;
    const reason = result.terminalReason;
    reasonCount.set(reason, (reasonCount.get(reason) ?? 0) + 1);
  }
}
process.stdout.write(JSON.stringify({
  files: files.length,
  phases,
  complete,
  completeRate: complete / Math.max(1, phases),
  rejected,
  budget,
  averagePlannerIntents: totalIntents / Math.max(1, phases),
  averageLoggedIntents: totalOldIntents / Math.max(1, phases),
  prefixAgreement: totalPrefixMatches / Math.max(1, totalPrefixCount),
  reasons: Object.fromEntries(reasonCount),
}) + '\n');
