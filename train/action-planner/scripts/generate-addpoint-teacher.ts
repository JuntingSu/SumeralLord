// 用 1.5-ply 搜索教师生成 ADD_POINT 蒸馏数据。
// 教师：第一轮补防守缺口 → 第二轮候选对 → 8 个方案 → 对手走一个 ACTION + 我方走一个 ACTION → 评分选最优。
// 输出：局面特征 + 候选对特征 + 每兵被选中的目标/extra（skip 为全 0）。
//
// 用法: tsx action-planner/scripts/generate-addpoint-teacher.ts <logsDir> <out.jsonl> [maxGames] [maxPhases] [shard] [shards]
import { createWriteStream, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { applyIntent, isStrongholdTerrain, TERRAIN } from '@dl/shared';
import type { GameState } from '@dl/shared';
import { extractAddPointPhasesWithFinal } from '../lib/addpoint.js';
import { addPointStateFeatures, buildAddPointContext } from '../lib/addpoint.js';
import {
  applyAllocationIntents,
  computePairCandidates,
  defenseOnlyAllocation,
  type PairCandidate,
} from '../lib/addpoint-pair.js';
import { searchAddPointTeacher } from '../lib/addpoint-teacher.js';
import { pairFeatures } from '../lib/addpoint-pair-features.js';
import { addPointOpponentRolloutValue } from '../lib/addpoint-opponent-rollout.js';
import { planAction } from '../lib/search.js';
import { OnnxActionPolicy } from '../lib/onnx-policy.js';
import { parseLogText } from '../../il-ppo/env/env.js';

const input = process.argv[2] ?? 'v1/runs/logs-v45v65-argmax';
const output = process.argv[3] ?? 'temp/addpoint/teacher-pairs.jsonl';
const maxGames = Number(process.argv[4] ?? '80');
const maxPhases = Number(process.argv[5] ?? '2000');
const shard = Number(process.argv[6] ?? '0');
const shards = Math.max(1, Number(process.argv[7] ?? '1'));
const actionModel = process.argv[8] ?? 'action-planner/action-pointer-v2.onnx';
const fileOffset = Number(process.argv[9] ?? '0');

const files = (() => {
  const st = statSync(input);
  const all = st.isDirectory()
    ? readdirSync(input).filter((name) => /^game-.*\.jsonl$/.test(name)).sort().map((name) => path.join(input, name))
    : [input];
  return all.slice(fileOffset).filter((_, index) => index % shards === shard).slice(0, maxGames);
})();

const actionPolicy = await OnnxActionPolicy.load(actionModel);
const out = createWriteStream(output, { encoding: 'utf8' });
const stats = { files: files.length, phases: 0, kept: 0, anchors: 0, skipped: 0, pairs: 0, positives: 0, output };
let written = 0;

function opponentPlan(state: GameState, seat: number) {
  return planAction(state, {
    mode: 'beam',
    beamWidth: 2,
    policy: (observation) => actionPolicy.choose(observation),
    budget: { maxDepth: 100, maxNodes: 60, maxApplyCalls: 300 },
    completeAfterBudget: true,
  });
}

for (const file of files) {
  if (written >= maxPhases) break;
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    continue;
  }
  const parsed = parseLogText(text);
  if (!parsed) continue;
  const examples = extractAddPointPhasesWithFinal(parsed).examples;
  for (const example of examples) {
    if (written >= maxPhases) break;
    if (!example.complete || example.pointsAtStart <= 0 || example.targetTiles.length < 2) continue;
    stats.phases++;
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
    const pairResult = computePairCandidates(afterDefense, example.seat, {
      remaining,
      maxTargetsPerSoldier: 8,
      targetMode: 'all',
    });
    if (pairResult.pairs.length === 0) {
      stats.skipped++;
      continue;
    }
    try {
      const teacher = await searchAddPointTeacher(afterDefense, example.seat, {
        planValue: async (valueState, valueSeat, allocation) =>
          (await addPointOpponentRolloutValue(valueState, valueSeat, allocation, {
            planOpponent: async (opponentState, opponentSeat) =>
              (await opponentPlan(opponentState, opponentSeat)).intents,
            planOurAction: (ourState, ourSeat) => planAction(ourState, {
              mode: 'beam',
              beamWidth: 2,
              policy: (observation) => actionPolicy.choose(observation),
              budget: { maxDepth: 100, maxNodes: 80, maxApplyCalls: 400 },
              completeAfterBudget: true,
            }).then((plan) => [...plan.intents]),
          })).value,
        maxTargetsPerSoldier: 8,
        targetMode: 'all',
        maxPlans: 8,
        anchorMargin: 0,
        includeAnchor: false,
        exposedFill: true,
      });
      const ctx = buildAddPointContext(afterDefense, example.seat);
      const soldierIndex = new Map(pairResult.soldiers.map((tile, index) => [tile, index]));
      const stateFeatures = addPointStateFeatures(ctx).map((value) => Math.round(value * 1000) / 1000);
      const records: Array<{
        sid: number;
        tile: number;
        target: number;
        features: number[];
        y: number;
        extra: number;
      }> = [];
      const choices = teacher.best.choices;
      for (const pair of pairResult.pairs) {
        const sid = soldierIndex.get(pair.soldierTile) ?? -1;
        if (sid < 0) continue;
        const info = ctx.targetInfo.find((item) => item.tile === pair.soldierTile);
        if (!info) continue;
        const chosen = choices.get(pair.soldierTile);
        const allocated = teacher.best.round2.get(pair.soldierTile) ?? 0;
        const positive = chosen && chosen.targetTile === pair.targetTile && allocated >= pair.base;
        const extra = positive ? Math.max(0, Math.min(4, allocated - pair.base)) : 0;
        records.push({
          sid,
          tile: pair.soldierTile,
          target: pair.targetTile,
          features: pairFeatures(afterDefense, example.seat, info, pair),
          y: positive ? 1 : 0,
          extra,
        });
      }
      const positives = records.filter((record) => record.y === 1).length;
      stats.pairs += records.length;
      stats.positives += positives;
      if (choices.size === 0) stats.anchors++;
      out.write(`${JSON.stringify({
        g: example.gameId,
        t: example.turn,
        s: example.seat,
        P: example.pointsAtStart,
        R: remaining,
        A: choices.size === 0 ? 1 : 0,
        S: stateFeatures,
        soldiers: pairResult.soldiers,
        records,
      })}\n`);
      written++;
      stats.kept++;
    } catch (error) {
      stats.skipped++;
      process.stderr.write(`${file} phase ${example.phaseIndex}: ${String(error)}\n`);
    }
  }
}

out.end();
out.on('finish', () => {
  process.stdout.write(`${JSON.stringify(stats)}\n`);
});
