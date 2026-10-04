// params.ts — 训练参数定义、默认值与参数 json 加载
// 参数来源：train-params.json（train-v2.ts 启动时读取；可用 --params <path> 指定其他路径）。
// json 中省略/null 的字段回退默认；数值字段做类型校验，非法即抛错。
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';

/** 手工分步模式（缺省 = 全自动连续循环） */
export type TrainStage = 'selfplay' | 'extract' | 'fit' | 'warmup';

export interface TrainParams {
  /** worker 子进程数；0 = 自动（逻辑核数一半，留余量给 Python 拟合） */
  workers: number;
  gamesPerRound: number;
  gateGames: number;
  gateSims: number;
  dataSimsMin: number;
  dataSimsMax: number;
  tauStart: number;
  tauEnd: number;
  tauGames: number;
  epochs: number;
  lr: number;
  maxSamples: number;
  /** 轮数上限；0 = 无限 */
  maxRounds: number;
  /** 保留最近 N 轮样本（0/负 = 全部保留；磁盘占用约 10GB+/轮，默认 2 轮） */
  keepRounds: number;
  /** warmup（v1 示范拟合种子）轮数（缺省 10：小数据多拟合几轮） */
  warmupEpochs: number;
  /** 单局步数上限；0 = 驱动默认（1000） */
  maxSteps: number;
  /** 示范损失初始权重与每轮衰减（决策定稿 §7：λ_bc 初始 1.0、每轮 ×0.9） */
  lambdaBcInit: number;
  lambdaBcDecay: number;
  /** 对手抽取权重（(0,1) 概率；对手池权重 = 1 − v45 − rule） */
  opponentV45Weight: number;
  opponentRuleWeight: number;
  /** 池模型对 v45 胜率 > 该值 → 移除 v45 对手 */
  opponentV45RemoveWinRate: number;
  /** 池模型对规则 AI 胜率 > 该值 → 移除规则 AI 对手 */
  opponentRuleRemoveWinRate: number;
  /** 手工分步模式（缺省 undefined = 全自动连续循环） */
  stage?: TrainStage;
}

export const DEFAULT_PARAMS: TrainParams = {
  workers: 0, // 0 = 自动（逻辑核数一半，留余量给 Python 拟合）
  gamesPerRound: 1000,
  gateGames: 100,
  gateSims: 100,
  dataSimsMin: 5,
  dataSimsMax: 200,
  tauStart: 10,
  tauEnd: 0.5,
  tauGames: 10000,
  epochs: 3,
  lr: 1e-3,
  maxSamples: 300_000,
  maxRounds: 0, // 0 = 无限
  keepRounds: 2,
  warmupEpochs: 10,
  maxSteps: 0, // 0 = 驱动默认（1000）
  lambdaBcInit: 1.0,
  lambdaBcDecay: 0.9,
  // 对手抽取（6:3:1 → v45=0.3、规则 AI=0.1、池=0.6）
  opponentV45Weight: 0.3,
  opponentRuleWeight: 0.1,
  opponentV45RemoveWinRate: 0.65,
  opponentRuleRemoveWinRate: 0.7,
};

const STAGES: readonly TrainStage[] = ['selfplay', 'extract', 'fit', 'warmup'];

/** 数值字段读取：null/省略 = 默认；非有限数值抛错 */
function readNum(raw: Record<string, unknown>, key: string): number | undefined {
  const v = raw[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw new Error(`参数 ${key} 必须是有限数值（当前：${JSON.stringify(v)}）`);
  }
  return v;
}

/**
 * 从参数 json 加载训练参数：json 中显式给出的字段覆盖默认值（null/省略 = 默认）。
 * 文件缺失 → 警告并返回默认参数。加载后规范化（workers 0 → 自动）并校验关键约束。
 */
export function loadParamsFile(file: string): TrainParams {
  if (!existsSync(file)) {
    console.warn(`[train-v2] 参数文件不存在：${file}（使用默认参数）`);
    return normalizeParams({ ...DEFAULT_PARAMS });
  }
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  } catch (e) {
    throw new Error(`参数文件解析失败：${file}（${String(e)}）`);
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error(`参数文件格式异常（应为 JSON 对象）：${file}`);
  }

  const p: TrainParams = { ...DEFAULT_PARAMS };
  const numKeys: Array<keyof Omit<TrainParams, 'stage'>> = [
    'workers', 'gamesPerRound', 'gateGames', 'gateSims',
    'dataSimsMin', 'dataSimsMax', 'tauStart', 'tauEnd', 'tauGames',
    'epochs', 'lr', 'maxSamples', 'maxRounds', 'keepRounds',
    'warmupEpochs', 'maxSteps', 'lambdaBcInit', 'lambdaBcDecay',
    'opponentV45Weight', 'opponentRuleWeight',
    'opponentV45RemoveWinRate', 'opponentRuleRemoveWinRate',
  ];
  for (const key of numKeys) {
    const v = readNum(raw, key);
    if (v !== undefined) p[key] = v;
  }
  if (raw.stage !== undefined && raw.stage !== null) {
    if (typeof raw.stage !== 'string' || !STAGES.includes(raw.stage as TrainStage)) {
      throw new Error(`参数 stage 必须是 ${STAGES.join('/')} 之一（当前：${JSON.stringify(raw.stage)}）`);
    }
    p.stage = raw.stage as TrainStage;
  }
  return normalizeParams(p);
}

/** 规范化与校验：workers 0 → 自动；maxRounds/maxSteps 0 → 无限/驱动默认；权重约束 */
export function normalizeParams(p: TrainParams): TrainParams {
  if (p.workers <= 0) p.workers = Math.max(1, Math.floor(os.cpus().length / 2)); // 0 = 自动
  if (p.maxRounds <= 0) p.maxRounds = Infinity; // 0 = 无限
  if (p.maxSteps <= 0) p.maxSteps = 1000; // 0 = 驱动默认
  if (p.opponentV45Weight <= 0 || p.opponentRuleWeight <= 0) {
    throw new Error('对手抽取权重必须 > 0（(0,1) 概率）');
  }
  if (p.opponentV45Weight + p.opponentRuleWeight >= 1) {
    throw new Error(
      `对手抽取权重之和必须 < 1（当前 v45=${p.opponentV45Weight} + rule=${p.opponentRuleWeight}，对手池权重 = 1 − 之和）`,
    );
  }
  if (p.opponentV45RemoveWinRate <= 0 || p.opponentRuleRemoveWinRate <= 0 || p.opponentV45RemoveWinRate >= 1 || p.opponentRuleRemoveWinRate >= 1) {
    throw new Error('对手移除胜率阈值必须是 (0,1) 之间的值');
  }
  return p;
}
