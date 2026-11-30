import { createWriteStream, readFileSync, readdirSync, statSync } from 'node:fs';
import { once } from 'node:events';
import path from 'node:path';
import { extractActionPhasesWithFinalFromText } from '../lib/replay.js';
import { outcomeForSeat, phaseToTeacherRecords, type TeacherSourceMeta } from '../lib/teacher.js';

interface ProvenanceRow {
  gameIndex: number;
  gameId: string;
  seat1Version: number | null;
  seat2Version: number | null;
  reason: string | null;
  winningTeam: number | null;
  turns: number | null;
  steps: number | null;
}

function parseCsv(file: string): Map<string, ProvenanceRow> {
  const rows = new Map<string, ProvenanceRow>();
  try {
    const lines = readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean);
    for (const line of lines.slice(1)) {
      const parts = line.split(',');
      if (parts.length < 10) continue;
      const numberOrNull = (value: string): number | null => {
        const n = Number(value.replace(/^v/, ''));
        return Number.isFinite(n) ? n : null;
      };
      rows.set(parts[1], {
        gameIndex: Number(parts[0]),
        gameId: parts[1],
        seat1Version: numberOrNull(parts[3]),
        seat2Version: numberOrNull(parts[4]),
        reason: parts[5] || null,
        winningTeam: numberOrNull(parts[6]),
        turns: numberOrNull(parts[7]),
        steps: numberOrNull(parts[8]),
      });
    }
  } catch {
    /* Provenance is optional; the replay remains usable without games.csv. */
  }
  return rows;
}

function usage(): never {
  throw new Error('usage: tsx extract-teacher.ts <logsDir|file> <out.jsonl> [argmax|sample] [temperature]');
}

const input = process.argv[2];
const output = process.argv[3];
if (!input || !output) usage();
const searchMode = (process.argv[4] ?? 'unknown') as TeacherSourceMeta['searchMode'];
const temperatureValue = process.argv[5] === undefined ? null : Number(process.argv[5]);
const maxGamesValue = process.argv[6] === undefined ? Infinity : Number(process.argv[6]);
const maxGames = Number.isFinite(maxGamesValue) ? Math.max(0, maxGamesValue) : Infinity;
const temperature = temperatureValue !== null && Number.isFinite(temperatureValue) ? temperatureValue : null;
const inputStat = statSync(input);
const files = inputStat.isDirectory()
  ? readdirSync(input).filter((name) => /^game-.*\.jsonl$/.test(name)).sort().map((name) => path.join(input, name))
  : [input];
const provenance = inputStat.isDirectory() ? parseCsv(path.join(input, 'games.csv')) : new Map<string, ProvenanceRow>();
const sourceMode = input.includes('v45v65') ? 'v1-selfplay' as const : 'unknown' as const;
const outputStream = createWriteStream(output, { encoding: 'utf8' });
let needsNewline = false;
let games = 0;
let phases = 0;
let records = 0;
let unmatched = 0;
let censored = 0;
for (const file of files.slice(0, maxGames)) {
  const extracted = extractActionPhasesWithFinalFromText(readFileSync(file, 'utf8'));
  if (!extracted) continue;
  const examples = extracted.examples;
  games++;
  const gameId = examples[0]?.gameId ?? path.basename(file, '.jsonl');
  const meta = provenance.get(gameId);
  const isCensored = meta?.reason === 'step_cap' || meta?.reason === 'turn_cap' || meta?.reason === 'stall' || examples.some((example) => !example.complete);
  if (isCensored) censored++;
  const source: TeacherSourceMeta = {
    source: sourceMode,
    searchMode: searchMode === 'argmax' || searchMode === 'sample' ? searchMode : 'unknown',
    temperature,
    seatWeightVersion: null,
    truncated: meta?.reason === 'step_cap' || meta?.reason === 'turn_cap' || meta?.reason === 'stall',
    censored: isCensored,
    gameReason: meta?.reason ?? null,
  };
  for (const example of examples) {
    const result = phaseToTeacherRecords(example, source, outcomeForSeat(extracted.finalState, example.seat));
    for (const record of result.records) {
      const line = `${needsNewline ? '\n' : ''}${JSON.stringify(record)}`;
      if (!outputStream.write(line)) await once(outputStream, 'drain');
      needsNewline = true;
    }
    phases++;
    records += result.records.length;
    unmatched += result.unmatched;
  }
}
outputStream.end();
await once(outputStream, 'close');
process.stdout.write(JSON.stringify({ files: files.length, games, phases, records, unmatched, censored, output }) + '\n');
