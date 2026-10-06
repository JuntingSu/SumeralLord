// annotations.ts — 人类加点标注 → 加点头 BC 样本（执行规格 §4.3，可单测核心）
//
// 输入 labeled 题目（自包含局面快照，格式见 docs/加点示范题-文件结构说明书.md）：
//   { position, addpointPlan, points, phase, ... }
// 归约规则（§4.3）：
//   - 单兵全量分配（分配之和 = points 且单目标兵、plan 无 switch）→ 目标 = 饱和(i)（单步）；
//   - 分散分配 → 目标 = 规范序 +1 序列（逐步 CE，前缀状态由 applyIntent 推进）；
//   - 分配之和 < 可用点数（plan 末尾含 SWITCH_PHASE）→ 序列末尾追加 switch。
// 每个决策点的合法列表按规范序（minUnit = 上次 +1 目标）过滤，与 MCTS 掩码一致；
// z = NaN（无终局标签，训练时跳过价值损失）。
import { applyIntent } from '@dl/shared';
import type { GameState, PlayerIntent } from '@dl/shared';
import { intentToAction, legalActionList } from './actions.js';
import { encodeState } from './encode.js';
import type { TrainSample } from './driver.js';

export interface LabeledQuestion {
  id: string;
  sourceGameId?: string;
  mapId?: string;
  seat: number;
  points: number;
  phase: 'ACTION' | 'ADD_POINT';
  position: GameState;
  addpointPlan: PlayerIntent[];
}

/** 归约：最终分配 → BC 目标序列（§4.3） */
export function reducePlan(q: Pick<LabeledQuestion, 'points'>, plan: PlayerIntent[]): PlayerIntent[] {
  const addOnes = plan.filter(
    (p): p is Extract<PlayerIntent, { intentType: 'ADD_POINT' }> =>
      p.intentType === 'ADD_POINT' && p.amount === 1,
  );
  const hasSwitch = plan.some((p) => p.intentType === 'SWITCH_PHASE');
  // 单兵全量：所有 +1 同一目标、总量 = 可用点数、未留点 → 饱和（单步）
  if (
    !hasSwitch &&
    addOnes.length > 0 &&
    addOnes.length === q.points &&
    addOnes.every((p) => p.coordinate === addOnes[0].coordinate)
  ) {
    return [{ intentType: 'ADD_POINT', coordinate: addOnes[0].coordinate, amount: q.points }];
  }
  return [...plan]; // 分散分配 / 留点：plan 原样（已规范序）
}

/**
 * 单题 → 逐步样本（目标动作 one-hot over 规范序合法列表；z = NaN）。
 * 任何不一致（切阶段失败 / 目标非法 / 应用被拒）→ 返回 null（调用方跳过并告警）。
 */
export function questionToSamples(q: LabeledQuestion): TrainSample[] | null {
  // 自包含快照可直接作为 reducer 状态；ACTION 相位先切换进加点阶段
  let state: GameState = q.position;
  if (state.phase === 'ACTION') {
    const r = applyIntent(state, { actor: { kind: 'PLAYER', seat: state.currentSeat }, intent: { intentType: 'SWITCH_PHASE' } });
    if (!r.ok) return null;
    state = r.state;
  }
  if (state.phase !== 'ADD_POINT') return null;

  const targets = reducePlan(q, q.addpointPlan);
  if (targets.length === 0) return null;

  const out: TrainSample[] = [];
  let minUnit = 0; // 规范序下界（与 mcts.ts 一致：+1 后推进到目标格，其余重置）
  for (const intent of targets) {
    const legal = legalActionList(state, minUnit);
    const actionIdx = intentToAction(state, intent);
    const pos = actionIdx !== null ? legal.indexOf(actionIdx) : -1;
    if (pos < 0) return null;
    const enc = encodeState(state);
    const pi: [number, number][] = legal.map((idx, i) => [idx, i === pos ? 1 : 0]);
    out.push({
      gameId: `human-${q.id}`,
      mapId: q.mapId ?? 'unknown',
      turn: state.turn,
      seat: state.currentSeat,
      phase: state.phase,
      nTiles: state.tiles.length,
      rows: state.rows,
      columns: state.columns,
      cls: enc.cls,
      tiles: enc.tiles,
      pi,
      z: Number.NaN, // 无终局标签：训练时跳过价值损失
    });
    // 推进局面 + minUnit（+1 → 推进；饱和/switch → 会话结束重置）
    const r = applyIntent(state, { actor: { kind: 'PLAYER', seat: state.currentSeat }, intent });
    if (!r.ok) return null;
    state = r.state;
    minUnit = intent.intentType === 'ADD_POINT' && intent.amount === 1 ? intent.coordinate : 0;
  }
  return out;
}
