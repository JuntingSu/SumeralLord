// opponents.ts — 训练外部对手（v45 权重 AI / 游戏规则 AI）管理
//
// 抽取：每局以「v45 + 规则AI」总概率安排一个外部对手（类型按 v45:rule 原权重分配、座位随机），
//   否则双方都来自对手池 —— 对局类型比例精确为 池 : v45 : 规则AI = (1−v45−rule) : v45 : rule
//   （如 6:3:1）；v45/rule 权重为 (0,1) 训练参数（见 lib/params.ts，阶段 2 迁入参数 json）。
//   每局至多一个外部对手 → 恒有至少一方来自对手池（决策批准）。被移除的类型不再被安排。
// 胜率统计（决策批准口径）：只统计「池模型 vs 该外部对手」的对局（每局恰有一方为池），
//   以池模型视角计胜率；池侧胜率 > 阈值 → 移除该对手（v45: 65%、规则 AI: 70%，参数化）。
// 持久化在 runs/opponents.json —— 独立于 pool.json（对手池文件不受影响）。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export type OpponentKind = 'pool' | 'v45' | 'rule';

export interface OpponentTrack {
  /** 是否参与抽取（被移除 = false） */
  enabled: boolean;
  /** 该对手参与、另一方为池模型的对局中池侧胜场 */
  poolWins: number;
  /** 该对手参与、另一方为池模型的对局数 */
  poolGames: number;
}

export interface OpponentsState {
  v45: OpponentTrack;
  rule: OpponentTrack;
}

export interface OpponentWeights {
  /** (0,1) 概率：抽到 v45 对手 */
  v45: number;
  /** (0,1) 概率：抽到规则 AI 对手 */
  rule: number;
}

export interface OpponentRemoveThresholds {
  v45: number;
  rule: number;
}

export function defaultOpponentsState(): OpponentsState {
  return {
    v45: { enabled: true, poolWins: 0, poolGames: 0 },
    rule: { enabled: true, poolWins: 0, poolGames: 0 },
  };
}

export function loadOpponents(file: string): OpponentsState {
  const norm = defaultOpponentsState();
  if (!existsSync(file)) return norm;
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<OpponentsState>;
    for (const k of ['v45', 'rule'] as const) {
      const r = raw[k];
      if (!r) continue;
      norm[k].enabled = r.enabled !== false;
      norm[k].poolWins = r.poolWins ?? 0;
      norm[k].poolGames = r.poolGames ?? 0;
    }
  } catch {
    /* 损坏文件回退默认 */
  }
  return norm;
}

export function saveOpponents(file: string, state: OpponentsState): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(state, null, 2));
}

/** 抽取一个外部对手类型：先以「启用类型权重之和」的概率决定本局安排外部对手（否则 null），
 *  再按 v45/rule 原权重分配类型。 */
function drawExternal(state: OpponentsState, w: OpponentWeights, rng: () => number): 'v45' | 'rule' | null {
  const enabled: Array<'v45' | 'rule'> = [];
  if (state.v45.enabled) enabled.push('v45');
  if (state.rule.enabled) enabled.push('rule');
  const total = enabled.reduce((s, k) => s + (k === 'v45' ? w.v45 : w.rule), 0);
  if (total <= 0) return null;
  if (rng() >= total) return null; // 本局不安排外部对手（双方都来自池）
  const r = rng() * total;
  let acc = 0;
  for (const k of enabled) {
    acc += k === 'v45' ? w.v45 : w.rule;
    if (r < acc) return k;
  }
  return enabled[enabled.length - 1];
}

/**
 * 抽取一局双方来源（[seat1 侧, seat2 侧]）。
 * 以「v45 + 规则AI」总概率安排一个外部对手（类型按 v45:rule 原权重分配，座位随机），
 * 否则双方都来自对手池 —— 每局至多一个外部对手，恒有至少一方来自对手池（决策批准），
 * 且对局类型比例精确为 池 : v45 : 规则AI = (1−v45−rule) : v45 : rule（如 6:3:1）。
 */
export function drawOpponentKinds(
  state: OpponentsState,
  w: OpponentWeights,
  rng: () => number = Math.random,
): [OpponentKind, OpponentKind] {
  const ext = drawExternal(state, w, rng);
  if (ext === null) return ['pool', 'pool'];
  return rng() < 0.5 ? [ext, 'pool'] : ['pool', ext];
}

/**
 * 记录一局「池模型 vs 外部对手」的对局结果（池侧视角）；池侧胜率 > 阈值 → 移除该对手。
 * 返回是否发生移除（调用方打日志）。
 */
export function recordOpponentGame(
  state: OpponentsState,
  kind: Exclude<OpponentKind, 'pool'>,
  poolSideWon: boolean,
  thresholds: OpponentRemoveThresholds,
): boolean {
  const t = state[kind];
  t.poolGames += 1;
  if (poolSideWon) t.poolWins += 1;
  if (!t.enabled) return false;
  const winRate = t.poolWins / t.poolGames;
  if (winRate > (kind === 'v45' ? thresholds.v45 : thresholds.rule)) {
    t.enabled = false;
    return true;
  }
  return false;
}
