// pool-worker.ts — 对手池自对弈 worker 子进程（专用于 gen-pool-selfplay）
// 由 scripts/gen-pool-selfplay.ts 以 `node --max-old-space-size=... --import tsx pool-worker.ts` 派生；
// IPC 接收对局任务（座 1/2 各一套 v45~v65 权重），回传日志 + 统计。不产样本、不落盘（落盘在主进程统一命名）。
import type { MapFullData } from '@dl/shared';
import { playSelfPlayGame } from '../lib/driver.js';
import type { GameStats } from '../lib/driver.js';
import type { TeWeights } from '../lib/eval.js';

export interface PoolJob {
  type: 'play';
  gameIndex: number;
  /** 对局 id（agent 侧确定性：p<gameIndex>） */
  gameId: string;
  map: MapFullData;
  /** 座 1 / 座 2 各自权重（对手池抽取结果；允许双方相同） */
  seatWeights: Record<number, TeWeights>;
  /** 各座次权重版本（溯源，随结果回传） */
  seatVersions: Record<number, number>;
  /** 根决策模式：sample（温度采样，τ 生效）| argmax（确定性最优，τ=0 语义） */
  mode: 'argmax' | 'sample';
  temperature: number;
  simulations: number;
  maxTurns: number;
  maxSteps: number;
  seed: string;
}

export interface PoolResult {
  type: 'result';
  gameIndex: number;
  /** 各座次权重版本（溯源） */
  seatVersions: Record<number, number>;
  stats: GameStats;
  log: object[];
  elapsedMs: number;
}

process.on('message', (job: PoolJob) => {
  if (!job || job.type !== 'play') return;
  const t0 = Date.now();
  const result = playSelfPlayGame(job.map, {
    weights: job.seatWeights[1], // 占位（seatWeights 覆盖）；保证单权重回退时行为确定
    seatWeights: job.seatWeights,
    gameId: job.gameId,
    mode: job.mode,
    temperature: job.temperature,
    simulations: job.simulations,
    maxTurns: job.maxTurns,
    maxSteps: job.maxSteps,
    seed: job.seed,
  });
  const reply: PoolResult = {
    type: 'result',
    gameIndex: job.gameIndex,
    seatVersions: job.seatVersions,
    stats: result.stats,
    log: result.log,
    elapsedMs: Date.now() - t0,
  };
  process.send!(reply);
});
