// 只读验证：ADD_POINT 第二轮候选对的数量、剪枝效果，以及 v1 加点能否被
// “x + extra ∈ [0,4]” 解释。
//
// 用法: tsx action-planner/scripts/measure-addpoint-pairs.ts <logsDir> <games> [out.json]
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  applyAllocationIntents,
  computePairCandidates,
  defenseOnlyAllocation,
} from '../lib/addpoint-pair.js';
import { extractAddPointPhasesWithFinal } from '../lib/addpoint.js';
import { parseLogText } from '../../il-ppo/env/env.js';

const input = process.argv[2] ?? 'v1/runs/logs-v45v65-argmax';
const games = Number(process.argv[3] ?? '100');
const output = process.argv[4] ?? '';
const targetMode = (process.argv[5] ?? 'strategic') as 'all' | 'strategic';
const cap = Number(process.argv[6] ?? '12');

const files = (() => {
  const st = statSync(input);
  if (!st.isDirectory()) return [input];
  return readdirSync(input)
    .filter((name) => /^game-.*\.jsonl$/.test(name))
    .sort()
    .map((name) => path.join(input, name))
    .slice(0, games);
})();

interface PhaseRow {
  pairs: number;
  pairsBeforeCap: number;
  soldiers: number;
  kept: number;
  remaining: number;
  v1Soldiers: number;
  v1Points: number;
  coveredByDefense: number;
  explainable: number;
  explainablePoints: number;
}

const rows: PhaseRow[] = [];
const pruneTotals = { no_target: 0, over_funded: 0, over_budget: 0, capped: 0 };
const samples: unknown[] = [];
const extraHist = new Map<number, number>();
const matchCountHist = new Map<number, number>();
let phases = 0;

for (const file of files) {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    continue;
  }
  const parsed = parseLogText(text);
  if (!parsed) continue;
  for (const example of extractAddPointPhasesWithFinal(parsed).examples) {
    if (!example.complete || example.pointsAtStart <= 0 || example.targetTiles.length === 0) continue;
    phases++;
    const defense = defenseOnlyAllocation(example.startState, example.seat);
    const afterDefense = applyAllocationIntents(example.startState, example.seat, defense);
    if (afterDefense.finished || afterDefense.currentSeat !== example.seat || afterDefense.phase !== 'ADD_POINT') {
      continue;
    }
    const remaining = afterDefense.forces.find((force) => force.seat === example.seat)?.points ?? 0;
    const pairResult = computePairCandidates(afterDefense, example.seat, {
      remaining,
      maxTargetsPerSoldier: cap,
      targetMode,
    });
    for (const key of Object.keys(pruneTotals) as Array<keyof typeof pruneTotals>) {
      pruneTotals[key] += pairResult.prune[key];
    }
    const pairsBeforeCap = pairResult.pairs.length + pairResult.prune.capped;
    const v1 = new Map<number, number>();
    example.targetTiles.forEach((tile, index) => {
      const amount = example.amounts[index];
      if (amount > 0) v1.set(tile, amount);
    });
    let coveredByDefense = 0;
    let explainable = 0;
    let explainablePoints = 0;
    let v1Points = 0;
    for (const [tile, amount] of v1) {
      v1Points += amount;
      const startSoldier = example.startState.tiles[tile].soldier;
      const afterSoldier = afterDefense.tiles[tile].soldier;
      if (!startSoldier || !afterSoldier) continue;
      const targetStrength = startSoldier.strength + amount;
      if (targetStrength <= afterSoldier.strength) {
        coveredByDefense++;
        continue;
      }
      const candidates = pairResult.perSoldier.get(tile) ?? [];
      const matches = candidates.filter((pair) => pair.x >= targetStrength - 4 && pair.x <= targetStrength);
      if (matches.length > 0) {
        explainable++;
        explainablePoints += amount;
        const bestX = Math.max(...matches.map((pair) => pair.x));
        const extra = targetStrength - bestX;
        extraHist.set(extra, (extraHist.get(extra) ?? 0) + 1);
        const bucket = Math.min(matches.length, 8);
        matchCountHist.set(bucket, (matchCountHist.get(bucket) ?? 0) + 1);
      }
    }
    rows.push({
      pairs: pairResult.pairs.length,
      pairsBeforeCap,
      soldiers: pairResult.soldiers.length,
      kept: pairResult.keptSoldiers.length,
      remaining,
      v1Soldiers: v1.size,
      v1Points,
      coveredByDefense,
      explainable,
      explainablePoints,
    });
    if (samples.length < 8 && pairResult.pairs.length > 0) {
      samples.push({
        game: example.gameId,
        turn: example.turn,
        seat: example.seat,
        points: example.pointsAtStart,
        remaining,
        v1: [...v1.entries()].slice(0, 6),
        pairs: pairResult.pairs.slice(0, 8),
        prune: pairResult.prune,
      });
    }
  }
}

const quantile = (values: number[], p: number): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
};
const sum = (values: number[]): number => values.reduce((a, b) => a + b, 0);
const pairCounts = rows.map((row) => row.pairs);
const v1Soldiers = sum(rows.map((row) => row.v1Soldiers));
const explainable = sum(rows.map((row) => row.explainable));
const covered = sum(rows.map((row) => row.coveredByDefense));
const v1Points = sum(rows.map((row) => row.v1Points));
const explainablePoints = sum(rows.map((row) => row.explainablePoints));
const report = {
  files: files.length,
  targetMode,
  cap,
  phases,
  rows: rows.length,
  pairs: {
    mean: sum(pairCounts) / Math.max(1, rows.length),
    p50: quantile(pairCounts, 50),
    p90: quantile(pairCounts, 90),
    p99: quantile(pairCounts, 99),
    max: pairCounts.length ? Math.max(...pairCounts) : 0,
  },
  soldiers: {
    mean: sum(rows.map((row) => row.soldiers)) / Math.max(1, rows.length),
    keptMean: sum(rows.map((row) => row.kept)) / Math.max(1, rows.length),
  },
  prune: pruneTotals,
  extraHist: Object.fromEntries([...extraHist.entries()].sort((a, b) => a[0] - b[0])),
  matchCountHist: Object.fromEntries([...matchCountHist.entries()].sort((a, b) => a[0] - b[0])),
  v1: {
    soldiersWithPoints: v1Soldiers,
    points: v1Points,
    coveredByDefense: covered,
    coveredRate: covered / Math.max(1, v1Soldiers),
    explainable,
    explainableRate: explainable / Math.max(1, v1Soldiers - covered),
    explainablePoints,
    explainablePointRate: explainablePoints / Math.max(1, v1Points),
  },
  samples,
};
const text = JSON.stringify(report, null, 2);
if (output) writeFileSync(output, `${text}\n`);
process.stdout.write(`${text}\n`);
