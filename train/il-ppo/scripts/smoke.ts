// scripts/smoke.ts — il-ppo 环境冒烟：解析 1 局 v1 日志 → 重放 → 观测尺寸/候选匹配率/段切分
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ILPPOEnv } from '../env/env.js';
import { matchCandidate, enumCandidates, amountToBin, moveRange } from '../env/tensorizer.js';
import {
  BYTES_PER_RECORD,
  SCALAR_DIM,
  FORCE_CAP,
  FORCE_DIM,
  NET_CAP,
  NET_FEATURES,
  SPATIAL_CHANNELS,
  PAD_TILES,
  EVENT_CAP,
  EVENT_DIM,
  PREV_DIM,
  CAND_CAP,
  CAND_DIM,
  AMOUNT_BIN_COUNT,
} from '../env/format.js';

const logFile = path.join(process.cwd(), 'v1/runs/logs/game-004461.jsonl');
const text = readFileSync(logFile, 'utf8');
const env = ILPPOEnv.fromLogText(text);
if (!env) throw new Error('日志解析失败');

console.log('地图:', env.state.rows, 'x', env.state.columns, 'cyl:', env.state.cylindrical);
console.log('势力:', env.state.forces.filter((f) => f.exists).map((f) => f.seat));

// 逐条重放，收集统计
let okCount = 0;
let rejected = 0;
let actionPts = 0;
let addPts = 0;
let switches = 0;
let matched = 0;
let unmatched = 0;
let validLabels = 0;
let obsChecks = 0;
let maxCand = 0;
let segs = 0;
let segLen = 0;
const parsed = (env as unknown as { parsed: never }); // noop

// 重新解析一遍以迭代意图
import { parseLogText } from '../env/env.js';
const pd = parseLogText(text)!;
let cur = ILPPOEnv.fromParsed(pd);
let prevPhase: string | null = null;

for (const item of pd.intents) {
  // 决策点观测
  const phase = cur.state.phase;
  if (phase === 'ACTION' || phase === 'ADD_POINT') {
    if (prevPhase !== phase) {
      if (segLen > 0) segs++;
      segLen = 0;
      prevPhase = phase;
    }
    segLen++;
    const v = cur.observeForLabel(item.intent);
    // 尺寸校验
    if (v.obs.scalar.length !== SCALAR_DIM) throw new Error('scalar 尺寸错误');
    if (v.obs.force.length !== FORCE_CAP * FORCE_DIM) throw new Error('force 尺寸错误');
    if (v.obs.net.length !== NET_CAP * NET_FEATURES) throw new Error('net 尺寸错误');
    if (v.obs.spatial.length !== SPATIAL_CHANNELS * PAD_TILES) throw new Error('spatial 尺寸错误');
    if (v.obs.events.length !== EVENT_CAP * EVENT_DIM) throw new Error('events 尺寸错误');
    if (v.obs.prev.length !== PREV_DIM) throw new Error('prev 尺寸错误');
    if (v.obs.cand.length !== CAND_CAP * CAND_DIM) throw new Error('cand 尺寸错误');
    obsChecks++;
    maxCand = Math.max(maxCand, v.candCount);
    // 标签匹配
    if (item.intent.intentType === 'SWITCH_PHASE') {
      switches++;
      validLabels++;
    } else {
      const idx = matchCandidate(v.candidates, item.intent);
      if (idx >= 0) {
        matched++;
        validLabels++;
      } else unmatched++;
    }
    if (item.intent.intentType === 'ADD_POINT') addPts++;
    else actionPts++;
  }
  const chain = cur.step(item.intent, item.fromSeat);
  if (chain.length > 0) okCount++;
  else rejected++;
}
if (segLen > 0) segs++;
console.log(`重放: ok=${okCount} rejected=${rejected}`);
console.log(`决策点: action=${actionPts} addPoint=${addPts} switch=${switches}`);
console.log(`标签匹配: matched=${matched} unmatched=${unmatched} valid=${validLabels} matchRate=${(matched / Math.max(1, matched + unmatched)).toFixed(4)}`);
console.log(`观测校验: ${obsChecks} 帧 OK, 最大候选数=${maxCand} (容量 ${CAND_CAP})`);
console.log(`阶段段数: ${segs}`);
console.log(`每拍字节: ${BYTES_PER_RECORD}`);

// 终局状态（用重放后的 cur）
console.log('终局:', cur.state.finished, 'winners:', cur.state.winners, 'winningTeam:', cur.state.winningTeam);
console.log('强制终结(500步):', cur.forcedEnd());

// 移动 BFS 抽查：找一个可动兵
const st = cur.state;
for (let i = 0; i < st.tiles.length; i++) {
  const s = st.tiles[i].soldier;
  if (s && s.hasMovement && s.owner === st.currentSeat) {
    const range = moveRange(st, env.geo, i, false);
    console.log(`移动BFS抽查: tile=${i} 兵力=${s.strength} linked=${s.isLinked} reach=${range?.length ?? 'null'}格`);
    break;
  }
}
// amount bin 抽查
console.log('amount bins:', [1, 2, 3, 4, 5, 6, 10, 15, 20, 25].map((a) => `${a}->${amountToBin(a, 30)}`).join(' '), '（30 点剩余）');
console.log('bins 数:', AMOUNT_BIN_COUNT);
