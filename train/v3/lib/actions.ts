// actions.ts — v3 双相位原子动作空间与合法掩码（执行规格 §2/§4）
//
// 双头动作空间（全局索引，与网络输出 [行动段, 加点段] 拼接顺序一致）：
//   行动段（ACTION 相位）：[0, nTiles×6)         每格 6 方向（移动/进攻共用）
//                          [nTiles×6]            行动切换（SWITCH_PHASE）
//   加点段（ADD_POINT 相位，offset = nTiles×6+1）：
//                          [offset, offset+nTiles×2)  每格 2 动作（+1 / 饱和）
//                          [offset+nTiles×2]     加点切换（SWITCH_PHASE）
//   总大小 = nTiles×8 + 2
//
// 饱和动作 = 剩余全部点数给目标兵（reducer ADD_POINT 无 amount 上限，恒合法；
//   点数归零后 reducer 自动结束回合，故饱和是加点会话的最后一步）。
// 规范序约束（可交换性消冗余）：加点会话内 +1 动作要求目标格 ≥ minUnit（上次 +1 目标），
//   每个不同分配恰好被一条非降序列覆盖；饱和/切换不受限。
//
// 掩码与 reducer 的意图校验一一对应，由 actions.test.ts 对拍保证。
import { isFullBreak, neighborsOf, TILE_OWNER } from '@dl/shared';
import type { GameState, PlayerIntent } from '@dl/shared';

export const DIRS_PER_TILE = 6;
export const ADDPT_PER_TILE = 2; // +1 / 饱和
export const ACTIONS_PER_TILE = DIRS_PER_TILE + ADDPT_PER_TILE; // 8

/** 行动段大小（含行动切换） */
export function actionSegmentSize(nTiles: number): number {
  return nTiles * DIRS_PER_TILE + 1;
}

/** 加点段起点（全局索引） */
export function addptSegmentOffset(nTiles: number): number {
  return actionSegmentSize(nTiles);
}

/** 动作空间总大小（给定格子数） */
export function actionCount(nTiles: number): number {
  return actionSegmentSize(nTiles) + nTiles * ADDPT_PER_TILE + 1;
}

/** 方向动作索引（dir ∈ [0, 6)，对应邻居表顺序；行动段内） */
export function dirActionIndex(tile: number, dir: number): number {
  return tile * DIRS_PER_TILE + dir;
}

/** 行动切换索引（行动段末尾） */
export function actionSwitchIndex(nTiles: number): number {
  return nTiles * DIRS_PER_TILE;
}

/** +1 动作索引（加点段内；tile = 目标格） */
export function addOneActionIndex(nTiles: number, tile: number): number {
  return addptSegmentOffset(nTiles) + tile * ADDPT_PER_TILE;
}

/** 饱和动作索引（加点段内；tile = 目标格） */
export function saturateActionIndex(nTiles: number, tile: number): number {
  return addptSegmentOffset(nTiles) + tile * ADDPT_PER_TILE + 1;
}

/** 加点切换索引（加点段末尾） */
export function addptSwitchIndex(nTiles: number): number {
  return addptSegmentOffset(nTiles) + nTiles * ADDPT_PER_TILE;
}

/** 同队判定：座位相等或队伍号相同；中立兵（野生/阻挡）与任何势力不同队 */
export function sameTeam(state: GameState, a: number, b: number): boolean {
  if (a === b) return true;
  const fa = state.forces.find((f) => f.seat === a);
  const fb = state.forces.find((f) => f.seat === b);
  return fa !== undefined && fb !== undefined && fa.team === fb.team;
}

/**
 * 合法动作掩码（1 = 合法），长度 actionCount(nTiles)；与 reducer 校验语义一致。
 * minUnit：加点会话内规范序下界（上次 +1 的目标格；行动相位/会话外传 0）。
 */
export function legalMask(state: GameState, minUnit = 0): Uint8Array {
  const n = state.tiles.length;
  const mask = new Uint8Array(actionCount(n));
  const seat = state.currentSeat;
  const geo = { rows: state.rows, columns: state.columns, cylindrical: state.cylindrical };

  if (state.phase === 'ACTION') {
    for (let t = 0; t < n; t++) {
      const s = state.tiles[t].soldier;
      if (!s || s.owner !== seat) continue;
      // 无移动力 / 兵力 1 连兵（永无移动力）→ 不可行动
      if (!s.hasMovement || (s.isLinked && s.strength === 1)) continue;
      const nbs = neighborsOf(t, geo);
      for (let d = 0; d < nbs.length; d++) {
        const nb = nbs[d];
        if (isFullBreak(state.tiles[nb].terrain)) continue; // 全断不可进入
        const ts = state.tiles[nb].soldier;
        if (ts && sameTeam(state, seat, ts.owner)) continue; // 同队不可进入/进攻
        mask[dirActionIndex(t, d)] = 1;
      }
    }
    mask[actionSwitchIndex(n)] = 1;
  } else if (state.phase === 'ADD_POINT') {
    const force = state.forces.find((f) => f.seat === seat);
    if (force && force.points > 0) {
      for (let t = 0; t < n; t++) {
        const s = state.tiles[t].soldier;
        if (!s || s.owner !== seat || !s.isLinked) continue; // 只能给本势力连兵加点
        if (t >= minUnit) mask[addOneActionIndex(n, t)] = 1; // +1：规范序约束
        mask[saturateActionIndex(n, t)] = 1; // 饱和：最后一步，不受限
      }
    }
    mask[addptSwitchIndex(n)] = 1;
  }

  return mask;
}

/**
 * 动作索引 → 意图（调用方须保证掩码合法性）。
 * 饱和动作 → ADD_POINT amount = 当前势力剩余点数（reducer 无上限，点数归零自动结束回合）。
 */
export function actionToIntent(state: GameState, idx: number): PlayerIntent {
  const n = state.tiles.length;
  const offset = addptSegmentOffset(n);
  const geo = { rows: state.rows, columns: state.columns, cylindrical: state.cylindrical };
  if (idx < n * DIRS_PER_TILE) {
    const tile = Math.floor(idx / DIRS_PER_TILE);
    return { intentType: 'MOVE', from: tile, to: neighborsOf(tile, geo)[idx % DIRS_PER_TILE] };
  }
  if (idx === actionSwitchIndex(n)) return { intentType: 'SWITCH_PHASE' };
  if (idx === addptSwitchIndex(n)) return { intentType: 'SWITCH_PHASE' };
  // 加点段
  const per = idx - offset;
  const tile = Math.floor(per / ADDPT_PER_TILE);
  const slot = per % ADDPT_PER_TILE;
  if (slot === 0) return { intentType: 'ADD_POINT', coordinate: tile, amount: 1 };
  const force = state.forces.find((f) => f.seat === state.currentSeat);
  const points = force?.points ?? 0;
  return { intentType: 'ADD_POINT', coordinate: tile, amount: Math.max(1, points) };
}

/**
 * 意图 → 动作索引（actionToIntent 的逆映射；标注/示范转换用）。
 * MOVE 与 ATTACK 映射到同一索引（移动进敌格自动转进攻，动作空间不区分）。
 * ADD_POINT：amount 1 → +1 动作；amount = 应用前剩余点数 → 饱和动作；
 *   其余 amount（1 < amount < points）无对应动作 → null（调用方拆分为多个 +1 步骤）。
 * SWITCH_PHASE 按当前相位映射到行动切换/加点切换。
 */
export function intentToAction(state: GameState, intent: PlayerIntent): number | null {
  const n = state.tiles.length;
  const geo = { rows: state.rows, columns: state.columns, cylindrical: state.cylindrical };
  switch (intent.intentType) {
    case 'MOVE':
    case 'ATTACK': {
      const nbs = neighborsOf(intent.from, geo);
      const dir = nbs.indexOf(intent.to);
      if (dir < 0) return null; // 非邻格：不合法
      return dirActionIndex(intent.from, dir);
    }
    case 'ADD_POINT': {
      if (intent.amount < 1) return null;
      const force = state.forces.find((f) => f.seat === state.currentSeat);
      const points = force?.points ?? 0;
      if (intent.amount === 1) return addOneActionIndex(n, intent.coordinate);
      if (intent.amount === points && points > 1) return saturateActionIndex(n, intent.coordinate);
      return null; // 中间档位无对应动作（拆分为多个 +1）
    }
    case 'SWITCH_PHASE':
      return state.phase === 'ACTION' ? actionSwitchIndex(n) : addptSwitchIndex(n);
    default:
      return null;
  }
}

/** 合法动作索引列表（掩码中为 1 的索引，升序）；minUnit 见 legalMask */
export function legalActionList(state: GameState, minUnit = 0): number[] {
  const mask = legalMask(state, minUnit);
  const out: number[] = [];
  for (let i = 0; i < mask.length; i++) if (mask[i] === 1) out.push(i);
  return out;
}

/** 中立归属（野生/阻挡）——掩码辅助判定 */
export function isNeutralOwner(owner: number): boolean {
  return owner === TILE_OWNER.WILD || owner === TILE_OWNER.BLOCKER;
}
