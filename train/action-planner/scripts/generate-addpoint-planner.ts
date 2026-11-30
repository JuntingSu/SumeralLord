// 用 v3+macro pair 生成 beam 候选，再用 value-after 选最优分配，产出蒸馏标签。
//
// 输出两份 NDJSON：
//   <out>           教师格式（S 31 维 + records 23 维 base pair features）
//   <out>.macro     宏特征（g,t,s,state[13],targets:{tile:[37]}）
//
// 用法:
//   tsx action-planner/scripts/generate-addpoint-planner.ts \
//     <logsDir> <teacherJsonl> <outJsonl> [shard] [shards] [maxPhases] \
//     [beamWidth] [topK] [leafLimit] [pairModel] [valueModel]
import { createReadStream, createWriteStream, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { extractAddPointPhasesWithFinal, addPointStateFeatures, buildAddPointContext } from '../lib/addpoint.js';
import { applyAllocationIntents, computePairCandidates, defenseOnlyAllocation } from '../lib/addpoint-pair.js';
import { pairFeatures } from '../lib/addpoint-pair-features.js';
import { exposedFill } from '../lib/addpoint-teacher.js';
import { buildMacroPhase } from '../lib/addpoint-macro.js';
import { OnnxAddPointPairPolicy } from '../lib/addpoint-pair-onnx.js';
import { OnnxValueAfterModel } from '../lib/addpoint-value-onnx.js';
import { parseLogText } from '../../il-ppo/env/env.js';
import type { GameState } from '@dl/shared';

const logsDir = process.argv[2];
const teacherJsonl = process.argv[3];
const output = process.argv[4];
if (!logsDir || !teacherJsonl || !output) {
  throw new Error('usage: generate-addpoint-planner.ts <logsDir> <teacherJsonl> <out.jsonl> [shard] [shards] [maxPhases] [beamWidth] [topK] [leafLimit] [pairModel] [valueModel]');
}
const shard = Number(process.argv[5] ?? '0');
const shards = Math.max(1, Number(process.argv[6] ?? '1'));
const maxPhases = Number(process.argv[7] ?? 'Infinity');
const beamWidth = Math.max(1, Number(process.argv[8] ?? '64'));
const topK = Math.max(1, Number(process.argv[9] ?? '4'));
const leafLimit = Math.max(1, Number(process.argv[10] ?? '24'));
const pairModel = process.argv[11] ?? 'action-planner/runs/addpoint/addpoint-pair-v3macro.onnx';
const valueModel = process.argv[12] ?? 'action-planner/runs/addpoint/value-after.onnx';

interface TeacherKey {
  g: string;
  t: number;
  s: number;
}
const keys = new Set<string>();
const gameIds = new Set<string>();
for await (const line of readline.createInterface({ input: createReadStream(teacherJsonl), crlfDelay: Infinity })) {
  if (!line) continue;
  const row = JSON.parse(line) as TeacherKey;
  keys.add(`${row.g}|${row.t}|${row.s}`);
  gameIds.add(row.g);
}

const files = readdirSync(logsDir)
  .filter((name) => /^game-.*\.jsonl$/.test(name))
  .sort()
  .map((name) => path.join(logsDir, name))
  .filter((_, index) => index % shards === shard);

const pairPolicy = await OnnxAddPointPairPolicy.load(pairModel);
const valuePolicy = await OnnxValueAfterModel.load(valueModel);
const out = createWriteStream(output, { encoding: 'utf8' });
const macroOut = createWriteStream(`${output}.macro`, { encoding: 'utf8' });
const stats = {
  teacherKeys: keys.size,
  files: files.length,
  gamesMatched: 0,
  phases: 0,
  written: 0,
  skipped: 0,
  beamWidth,
  topK,
  leafLimit,
  pairModel,
  valueModel,
  elapsedSec: 0,
};
const started = Date.now();

interface Choice {
  soldierTile: number;
  targetTile: number;
  amount: number;
  base: number;
  extra: number;
  logit: number;
}
interface Node {
  alloc: Map<number, number>;
  chosen: Map<number, Choice>;
  score: number;
  spent: number;
}

function applyPlan(state: GameState, seat: number, alloc: Map<number, number>): GameState {
  let current = applyAllocationIntents(state, seat, alloc);
  if (!current.finished && current.currentSeat === seat && current.phase === 'ADD_POINT') {
    const fill = exposedFill(current, seat);
    if (fill.size > 0) current = applyAllocationIntents(current, seat, fill);
  }
  return current;
}

for (const file of files) {
  if (stats.written >= maxPhases) break;
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    continue;
  }
  const firstLineEnd = text.indexOf(String.fromCharCode(10));
  const firstLine = firstLineEnd >= 0 ? text.slice(0, firstLineEnd) : text;
  let gameId = '';
  try {
    const start = JSON.parse(firstLine) as { gameId?: string };
    gameId = start.gameId ?? '';
  } catch {
    continue;
  }
  if (!gameIds.has(gameId)) continue;
  const parsed = parseLogText(text);
  if (!parsed) continue;
  stats.gamesMatched++;
  const examples = extractAddPointPhasesWithFinal(parsed).examples;
  for (const example of examples) {
    if (stats.written >= maxPhases) break;
    const key = `${gameId}|${example.turn}|${example.seat}`;
    if (!keys.has(key)) continue;
    stats.phases++;
    try {
      const defense = defenseOnlyAllocation(example.startState, example.seat);
      const afterDefense = applyAllocationIntents(example.startState, example.seat, defense);
      if (afterDefense.finished || afterDefense.currentSeat !== example.seat || afterDefense.phase !== 'ADD_POINT') {
        stats.skipped++;
        continue;
      }
      const remaining = afterDefense.forces.find((force) => force.seat === example.seat)?.points ?? 0;
      if (remaining <= 0) {
        stats.skipped++;
        continue;
      }

      const decision = await pairPolicy.decide(afterDefense, example.seat);
      if (decision.ranked.length === 0) {
        stats.skipped++;
        continue;
      }
      const bySoldier = new Map<number, typeof decision.ranked>();
      for (const item of decision.ranked) {
        const list = bySoldier.get(item.soldierTile) ?? [];
        list.push(item);
        bySoldier.set(item.soldierTile, list);
      }
      const soldiers = [...bySoldier.keys()].sort((a, b) => a - b);
      let nodes: Node[] = [{ alloc: new Map(), chosen: new Map(), score: 0, spent: 0 }];
      for (const soldier of soldiers) {
        const ranked = bySoldier.get(soldier)!;
        const choices = ranked
          .filter((item) => item.isSkip || item.amount <= remaining)
          .sort((a, b) => b.logit - a.logit)
          .slice(0, topK);
        const next: Node[] = [];
        for (const node of nodes) {
          for (const item of choices) {
            if (node.spent + item.amount > remaining) continue;
            const alloc = new Map(node.alloc);
            const chosen = new Map(node.chosen);
            if (!item.isSkip && item.targetTile >= 0 && item.amount > 0) {
              alloc.set(soldier, (alloc.get(soldier) ?? 0) + item.amount);
              chosen.set(soldier, {
                soldierTile: soldier,
                targetTile: item.targetTile,
                amount: item.amount,
                base: item.base,
                extra: Math.max(0, Math.min(4, item.amount - item.base)),
                logit: item.logit,
              });
            }
            next.push({
              alloc,
              chosen,
              score: node.score + item.logit,
              spent: node.spent + item.amount,
            });
          }
        }
        next.sort((a, b) => b.score - a.score);
        nodes = next.slice(0, beamWidth);
        if (nodes.length === 0) break;
      }
      if (nodes.length === 0) {
        stats.skipped++;
        continue;
      }
      const leaves = nodes.slice(0, leafLimit);
      let best: { node: Node; value: number } | null = null;
      for (const node of leaves) {
        const after = applyPlan(afterDefense, example.seat, node.alloc);
        const macroAfter = buildMacroPhase(after, example.seat);
        const value = await valuePolicy.scoreMacro(macroAfter.state, macroAfter.target);
        if (!best || value > best.value) best = { node, value };
      }
      if (!best) {
        stats.skipped++;
        continue;
      }

      const ctx = buildAddPointContext(afterDefense, example.seat);
      const pairResult = computePairCandidates(afterDefense, example.seat, {
        remaining,
        maxTargetsPerSoldier: 8,
        targetMode: 'all',
      });
      if (pairResult.pairs.length === 0) {
        stats.skipped++;
        continue;
      }
      const soldierIndex = new Map(pairResult.soldiers.map((tile, index) => [tile, index]));
      const infoByTile = new Map(ctx.targetInfo.map((info) => [info.tile, info]));
      const records: Array<{
        sid: number;
        tile: number;
        target: number;
        features: number[];
        y: number;
        extra: number;
      }> = [];
      for (const pair of pairResult.pairs) {
        const info = infoByTile.get(pair.soldierTile);
        if (!info) continue;
        const chosen = best.node.chosen.get(pair.soldierTile);
        const positive = chosen && chosen.targetTile === pair.targetTile;
        const extra = positive
          ? Math.max(0, Math.min(4, chosen.amount - pair.base))
          : 0;
        records.push({
          sid: soldierIndex.get(pair.soldierTile) ?? -1,
          tile: pair.soldierTile,
          target: pair.targetTile,
          features: pairFeatures(afterDefense, example.seat, info, pair),
          y: positive ? 1 : 0,
          extra,
        });
      }
      const macroBefore = buildMacroPhase(afterDefense, example.seat);
      const targets: Record<string, number[]> = {};
      for (const [tile, features] of macroBefore.target) targets[String(tile)] = features;
      out.write(`${JSON.stringify({
        g: gameId,
        t: example.turn,
        s: example.seat,
        P: example.pointsAtStart,
        R: remaining,
        Q: Math.round(best.value * 1000) / 1000,
        S: addPointStateFeatures(ctx).map((value) => Math.round(value * 1000) / 1000),
        soldiers: pairResult.soldiers,
        records,
      })}\n`);
      macroOut.write(`${JSON.stringify({
        g: gameId,
        t: example.turn,
        s: example.seat,
        state: macroBefore.state,
        targets,
      })}\n`);
      stats.written++;
    } catch (error) {
      stats.skipped++;
      process.stderr.write(`${file} phase ${example.phaseIndex}: ${String(error)}\n`);
    }
  }
}

out.end();
macroOut.end();
let pending = 2;
const finish = (): void => {
  pending--;
  if (pending > 0) return;
  stats.elapsedSec = Math.round((Date.now() - started) / 1000);
  process.stdout.write(`${JSON.stringify(stats)}\n`);
};
out.on('finish', finish);
macroOut.on('finish', finish);
