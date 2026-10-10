// env.test.ts — il-ppo 环境回归测试（单局 game-004461：重放一致性/观测尺寸/候选匹配/段边界）
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ILPPOEnv, parseLogText } from '../env/env.js';
import { matchCandidate, enumCandidates } from '../env/tensorizer.js';
import {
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
  META_DIM,
  BYTES_PER_RECORD,
} from '../env/format.js';

const TRAIN_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const logFile = path.join(TRAIN_ROOT, 'v1/runs/logs/game-004461.jsonl');
const text = readFileSync(logFile, 'utf8');

describe('il-ppo 环境', () => {
  it('解析并重放 v1 日志（全部意图被接受，终局与 GAME_OVER 一致）', () => {
    const pd = parseLogText(text);
    expect(pd).not.toBeNull();
    const env = ILPPOEnv.fromParsed(pd!);
    let ok = 0;
    for (const item of pd!.intents) {
      if (env.step(item.intent, item.fromSeat).length > 0) ok++;
    }
    expect(ok).toBe(pd!.intents.length);
    expect(env.state.finished).toBe(true);
    expect(env.state.winningTeam).toBe(2);
  });

  it('每决策点观测尺寸与 format 契约一致', () => {
    const env = ILPPOEnv.fromLogText(text)!;
    const pd = parseLogText(text)!;
    let frames = 0;
    for (const item of pd.intents) {
      if (env.state.phase === 'ACTION' || env.state.phase === 'ADD_POINT') {
        const v = env.observeForLabel(item.intent);
        expect(v.obs.scalar.length).toBe(SCALAR_DIM);
        expect(v.obs.force.length).toBe(FORCE_CAP * FORCE_DIM);
        expect(v.obs.net.length).toBe(NET_CAP * NET_FEATURES);
        expect(v.obs.spatial.length).toBe(SPATIAL_CHANNELS * PAD_TILES);
        expect(v.obs.events.length).toBe(EVENT_CAP * EVENT_DIM);
        expect(v.obs.prev.length).toBe(PREV_DIM);
        expect(v.obs.cand.length).toBe(CAND_CAP * CAND_DIM);
        frames++;
      }
      env.step(item.intent, item.fromSeat);
    }
    expect(frames).toBeGreaterThan(500);
  });

  it('候选匹配率 100%（v3 口径：加点二进制分解后逐操作匹配）', () => {
    const env = ILPPOEnv.fromLogText(text)!;
    const pd = parseLogText(text)!;
    let matched = 0;
    let total = 0;
    // 加点阶段缓冲（与 il-extract 同口径：合并 → 二进制分解 → 排序）
    let pendingAdd: Array<{ coordinate: number; amount: number }> = [];
    const flush = (): void => {
      if (pendingAdd.length === 0) return;
      const byCoord = new Map<number, number>();
      for (const p of pendingAdd) byCoord.set(p.coordinate, (byCoord.get(p.coordinate) ?? 0) + p.amount);
      const ops: Array<{ coordinate: number; amount: number }> = [];
      for (const [coord, tot] of byCoord) {
        if (tot <= 0 || tot > 63) continue;
        let rem = tot;
        for (let i = 5; i >= 0; i--) {
          const v = 1 << i;
          if (rem >= v) {
            ops.push({ coordinate: coord, amount: v });
            rem -= v;
          }
        }
      }
      ops.sort((a, b) => a.coordinate - b.coordinate || a.amount - b.amount);
      for (const op of ops) {
        const all = enumCandidates(env.state, env.geo);
        total++;
        const intent = { intentType: 'ADD_POINT' as const, coordinate: op.coordinate, amount: op.amount };
        if (matchCandidate(all, intent) >= 0) matched++;
        env.step(intent, env.state.currentSeat);
      }
      pendingAdd = [];
    };
    for (const item of pd.intents) {
      const phase = env.state.phase;
      if (phase === 'ADD_POINT' && item.intent.intentType === 'ADD_POINT' && item.intent.amount > 0) {
        pendingAdd.push({ coordinate: item.intent.coordinate, amount: item.intent.amount });
        continue;
      }
      if (phase === 'ADD_POINT') flush();
      if (phase === 'ACTION' || phase === 'ADD_POINT') {
        if (item.intent.intentType !== 'SWITCH_PHASE') {
          if (item.intent.intentType === 'ADD_POINT') {
            pendingAdd.push({ coordinate: item.intent.coordinate, amount: item.intent.amount });
            continue;
          }
          const all = enumCandidates(env.state, env.geo);
          total++;
          if (matchCandidate(all, item.intent) >= 0) matched++;
        }
      }
      env.step(item.intent, item.fromSeat);
    }
    flush();
    expect(matched).toBe(total);
  });

  it('二进制每拍字节数与契约一致', () => {
    // 与 python/data.py 的 BYTES_PER_RECORD 保持一致（契约回归）
    expect(BYTES_PER_RECORD).toBe(
      SCALAR_DIM +
        FORCE_CAP * FORCE_DIM +
        NET_CAP * NET_FEATURES +
        SPATIAL_CHANNELS * PAD_TILES +
        EVENT_CAP * EVENT_DIM +
        PREV_DIM +
        CAND_CAP * CAND_DIM +
        META_DIM * 2,
    );
  });

  it('强制终结规则（500 步未分胜负 → 连兵 >2 倍判胜/平局）', () => {
    const env = ILPPOEnv.fromLogText(text)!;
    const pd = parseLogText(text)!;
    for (const item of pd.intents) env.step(item.intent, item.fromSeat);
    // 正常对局不触发强制终结
    expect(env.forcedEnd()).toBeNull();
  });
});
