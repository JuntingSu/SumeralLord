// jsonlog.test.ts — JSONL 对局日志写入器回读一致性
// 流程：v1 测试日志重放 → 用 buildGameLog 重新落盘 → parseLogText 回读 → 断言意图一致、
// 重放全部被接受且终局一致（保证 ppo-rollout/il-eval --log-json 产物可被回放/il-extract 复用）
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { PlayerIntent } from '@dl/shared';
import { ILPPOEnv, parseLogText } from '../env/env.js';
import { buildGameLog } from '../env/jsonlog.js';

const TRAIN_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

describe('jsonlog 写入器', () => {
  it('重放 v1 日志 → 重新落盘 → 回读重放一致（意图全接受且终局相同）', () => {
    const text = readFileSync(path.join(TRAIN_ROOT, 'v1/runs/logs/game-004461.jsonl'), 'utf8');
    const pd = parseLogText(text);
    expect(pd).not.toBeNull();
    const env = ILPPOEnv.fromParsed(pd!);

    // 重放原始日志，收集被接受意图
    const applied: Array<{ intent: PlayerIntent; fromSeat: number }> = [];
    for (const item of pd!.intents) {
      if (env.step(item.intent, item.fromSeat).length > 0) {
        applied.push({ intent: item.intent, fromSeat: item.fromSeat });
      }
    }

    // 重新落盘
    const lines = buildGameLog(
      pd!.start.map,
      'regen-test',
      pd!.start.seed,
      pd!.start.timeSettings,
      pd!.start.seatAssignments,
      applied,
      env.state,
    );
    const tmp = path.join(TRAIN_ROOT, 'il-ppo/tests/.tmp-regen.jsonl');
    writeFileSync(tmp, lines.join('\n') + '\n');

    try {
      // 回读
      const pd2 = parseLogText(readFileSync(tmp, 'utf8'));
      expect(pd2).not.toBeNull();
      expect(pd2!.intents.length).toBe(applied.length);
      expect(pd2!.start.map.id).toBe(pd!.start.map.id);
      expect(pd2!.start.seed).toBe(pd!.start.seed);

      // 回读重放：全部接受且终局一致
      const env2 = ILPPOEnv.fromParsed(pd2!);
      for (const item of pd2!.intents) {
        expect(env2.step(item.intent, item.fromSeat).length).toBeGreaterThan(0);
      }
      expect(env2.state.finished).toBe(true);
      expect(env2.state.winningTeam).toBe(env.state.winningTeam);
      expect(env2.stepCount).toBe(env.stepCount);
    } finally {
      unlinkSync(tmp);
    }
  });
});
