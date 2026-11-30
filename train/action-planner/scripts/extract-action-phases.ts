import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { extractActionPhasesFromText } from '../lib/replay.js';
import { serializeDatasetRecord, toDatasetRecord } from '../lib/dataset.js';

function usage(): never {
  throw new Error('usage: tsx extract-action-phases.ts <logsDir|file> <out.jsonl>');
}

const input = process.argv[2];
const output = process.argv[3];
if (!input || !output) usage();

const files = (() => {
  const stat = statSync(input);
  if (!stat.isDirectory()) return [input];
  return readdirSync(input)
    .filter((name) => /^game-.*\.jsonl$/.test(name))
    .sort()
    .map((name) => path.join(input, name));
})();

const lines: string[] = [];
let games = 0;
let phases = 0;
let invalid = 0;
for (const file of files) {
  const examples = extractActionPhasesFromText(readFileSync(file, 'utf8'));
  if (!examples) {
    invalid++;
    continue;
  }
  games++;
  for (const example of examples) {
    lines.push(serializeDatasetRecord(toDatasetRecord(example)));
    phases++;
  }
}
writeFileSync(output, lines.length > 0 ? `${lines.join('\n')}\n` : '');
process.stdout.write(JSON.stringify({ files: files.length, games, phases, invalid, output }) + '\n');
