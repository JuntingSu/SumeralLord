// extract-v1-actions.ts — 阶段 0 数据管线①：v1 日志 → 行动头 BC 样本（执行规格 §1.1）
//
// 重放 v1 自对弈日志，仅收集 ACTION 相位决策点（加点段弃用，加点头走人类标注）：
//   每条样本 = 动作前局面编码 + v1 实际执行动作 one-hot（行动段）+ z = 终局标签（行动方视角）。
// 产物为 v3 二进制样本（writeSamplesBinary），供 train.py 加载。
//
// 用法：npx tsx v3/scripts/extract-v1-actions.ts [--dir ../v1/runs/logs] [--tail-ratio 0.6]
//       [--max-samples 500000] [--out ../runs/pretrain/v1-actions]
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { applyIntent, initState } from '@dl/shared';
import type { GameState, PlayerIntent } from '@dl/shared';
import { actionToIntent, intentToAction, legalActionList } from '../lib/actions.js';
import { encodeState } from '../lib/encode.js';
import { parseLogText } from '../lib/logparse.js';
import type { TrainSample } from '../lib/driver.js';
import { writeSamplesBinary } from '../lib/sampleio.js';
import { TRAIN_ROOT, V1_ACTIONS_DIR } from '../lib/paths.js';

function get(key: string): string | undefined {
  const i = process.argv.indexOf(`--${key}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const srcDir = get('dir') ?? path.join(TRAIN_ROOT, 'v1', 'runs', 'logs');
const outDir = get('out') ?? V1_ACTIONS_DIR;
const tailRatio = Number(get('tail-ratio') ?? '0.6');
const maxSamples = Number(get('max-samples') ?? '500000');

interface StepRec {
  state: GameState;
  intent: PlayerIntent;
  seat: number;
}

/** 重放一局 v1 日志：收集 ACTION 相位决策点（动作前局面 + 实际意图）；z 终局回填 */
function logToSamples(text: string): { gameId: string; samples: TrainSample[] } | null {
  const parsed = parseLogText(text);
  if (!parsed) return null;
  const { start, intents } = parsed;

  let state = initState({
    map: start.map,
    seatAssignments: start.seatAssignments,
    timeSettings: start.timeSettings,
    seed: start.seed,
  }).state;

  const steps: StepRec[] = [];
  for (const item of intents) {
    if (state.phase === 'ACTION') {
      steps.push({ state, intent: item.intent, seat: item.fromSeat });
    }
    const r = applyIntent(state, { actor: { kind: 'PLAYER', seat: item.fromSeat }, intent: item.intent });
    if (r.ok) state = r.state;
  }

  const wt = state.finished ? state.winningTeam : null;
  const teamOf = (s: number) => state.forces.find((f) => f.seat === s)?.team ?? -1;

  const out: TrainSample[] = [];
  for (const rec of steps) {
    const legal = legalActionList(rec.state);
    const actionIdx = intentToAction(rec.state, rec.intent);
    const pos = actionIdx !== null ? legal.indexOf(actionIdx) : -1;
    if (pos < 0) continue; // 防御：非法/不可映射动作（v1 日志只记录被接受的意图，理论不可达）
    const enc = encodeState(rec.state);
    const pi: [number, number][] = legal.map((idx, i) => [idx, i === pos ? 1 : 0]);
    out.push({
      gameId: `v1-${start.gameId}`,
      mapId: `v1-${start.map.id ?? 'unknown'}`,
      turn: rec.state.turn,
      seat: rec.seat,
      phase: rec.state.phase,
      nTiles: rec.state.tiles.length,
      rows: rec.state.rows,
      columns: rec.state.columns,
      cls: enc.cls,
      tiles: enc.tiles,
      pi,
      z: wt === null || wt < 0 ? 0 : teamOf(rec.seat) === wt ? 1 : -1,
    });
  }
  return out.length > 0 ? { gameId: start.gameId, samples: out } : null;
}

async function main(): Promise<void> {
  if (!existsSync(srcDir)) throw new Error(`v1 日志目录不存在：${srcDir}`);
  const files = readdirSync(srcDir)
    .filter((f) => f.endsWith('.jsonl'))
    .sort();
  const n = Math.max(1, Math.floor(files.length * tailRatio));
  const tail = files.slice(-n); // 尾部高质量对局（v65 收敛后）

  mkdirSync(outDir, { recursive: true });
  for (const f of readdirSync(outDir)) rmSync(path.join(outDir, f), { force: true }); // 清旧产物，避免跨次累积

  let games = 0;
  let samples = 0;
  let skipped = 0;
  for (const f of tail) {
    const text = readFileSync(path.join(srcDir, f), 'utf8');
    const conv = logToSamples(text);
    if (!conv) {
      skipped++;
      continue;
    }
    writeSamplesBinary(outDir, `v1-${conv.gameId}`, conv.samples);
    games++;
    samples += conv.samples.length;
    if (samples >= maxSamples) {
      console.log(`已到样本上限 ${maxSamples}，提前停止（已处理 ${tail.length} 局中的 ${games} 局）`);
      break;
    }
  }
  console.log(`[extract-v1-actions] 完成：${games} 局 / ${samples} 条行动段样本 → ${outDir}（跳过 ${skipped} 局）`);
}

main().catch((e) => {
  console.error('[extract-v1-actions] 失败：', e);
  process.exit(1);
});
