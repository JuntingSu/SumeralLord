// reach.ts — 单个兵在 ACTION 阶段的可达格与最大剩余兵力
//
// 只模拟移动（MOVE），不模拟攻击/占位链。用于：
//   - D 的可达空城（b 造点）；
//   - A 的贴脸/占城/覆盖候选；
//   - D 的 c 攻击位（移动到 A 兵邻格）。
//
// 移动规则（reducer §8.1.1 / §4.3）：
//   - 连兵：每步生成 strength-1 的复制兵，原点留 1；连兵 strength1 不可动；
//   - 断兵 strength>1：每步 strength-1；断兵 strength1 可移动一次后停；
//   - 全断不可进入；目标有兵不可进入；
//   - 接触失活 / 海洋-进入失活会让生成兵失去移动力，移动链终止。
// 这里只跟踪“移动链是否还能继续”，攻击后的停止不在此模块处理。
import { TERRAIN_PROPS, neighborsOf } from '@dl/shared';
import type { BoardGeometry, GameState } from '@dl/shared';
import { geoOf, hasContactInactiveSource, isOceanEntryInactive, sameTeamOf } from './util.js';

export interface ReachState {
  tile: number;
  /** 从起点到该格的完整路径（含起点） */
  path: number[];
  strength: number;
  isLinked: boolean;
  /** 落地后是否仍有移动力（能否继续下一步） */
  canContinue: boolean;
}

function adjacentToLinkedFriend(state: GameState, tile: number, owner: number, geo: BoardGeometry): boolean {
  for (const nb of neighborsOf(tile, geo)) {
    const s = state.tiles[nb].soldier;
    if (s && s.owner === owner && s.isLinked) return true;
  }
  return false;
}

/**
 * 从 from 的兵出发，返回可到达的格 → 最优状态。
 * 最优按 (strength, canContinue) 字典序；同格同 strength 时保留可继续的状态。
 */
export interface ReachOptions {
  /** 忽略当前 hasMovement（用于“下回合 D 的 PREPARE 会发移动力”的规划） */
  ignoreMovement?: boolean;
  /** 禁止进入的格（用于 A 可封路集合：D 必须找一条避开这些格的路径） */
  forbiddenTiles?: Set<number>;
}

export function reachableTiles(
  state: GameState,
  from: number,
  maxStates = 5000,
  opts: ReachOptions = {},
): Map<number, ReachState> {
  const out = new Map<number, ReachState>();
  const start = state.tiles[from].soldier;
  if (!start) return out;
  const geo = geoOf(state);
  const movable = opts.ignoreMovement || start.hasMovement;

  const startState: ReachState = {
    tile: from,
    path: [from],
    strength: start.strength,
    isLinked: start.isLinked,
    canContinue: movable && !(start.isLinked && start.strength <= 1),
  };
  out.set(from, startState);
  if (!startState.canContinue) return out;

  const queue: ReachState[] = [startState];
  let expanded = 0;
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (++expanded > maxStates) break;

    for (const nb of neighborsOf(cur.tile, geo)) {
      if (opts.forbiddenTiles?.has(nb)) continue;
      const tt = state.tiles[nb];
      if (tt.soldier) continue; // 有兵不可移动进入
      if (TERRAIN_PROPS[tt.terrain]?.connectivity === 'FULL_BREAK') continue;

      // 兵力消耗
      let newStrength: number;
      let canContinue: boolean;
      if (cur.isLinked) {
        newStrength = cur.strength - 1;
        canContinue = true;
      } else if (cur.strength === 1) {
        newStrength = 1;
        canContinue = false; // 断兵 1 移动后失去移动力
      } else {
        newStrength = cur.strength - 1;
        canContinue = true;
      }
      if (newStrength <= 0) continue;

      // 兵种：地形强制 + 重连（近似：只看初始局面里的同势力连兵友军）
      let newLinked: boolean;
      const conn = TERRAIN_PROPS[tt.terrain]?.connectivity;
      if (conn === 'HALF') newLinked = false;
      else if (conn === 'FULL_LINK') newLinked = true;
      else if (cur.isLinked) newLinked = true;
      else newLinked = adjacentToLinkedFriend(state, nb, start.owner, geo);
      if (newLinked && newStrength <= 1) canContinue = false;

      // 失活
      if (canContinue) {
        if (isOceanEntryInactive(state, cur.tile, nb)) canContinue = false;
        else if (hasContactInactiveSource(state, nb, start.owner, geo)) canContinue = false;
      }

      const next: ReachState = {
        tile: nb,
        path: [...cur.path, nb],
        strength: newStrength,
        isLinked: newLinked,
        canContinue,
      };

      const prev = out.get(nb);
      const better =
        !prev ||
        next.strength > prev.strength ||
        (next.strength === prev.strength && next.canContinue && !prev.canContinue) ||
        (next.strength === prev.strength && next.canContinue === prev.canContinue && next.path.length < prev.path.length);
      if (!better) continue;
      out.set(nb, next);
      if (canContinue) queue.push(next);
    }
  }

  return out;
}

/** 某方所有兵的“可达空城”合并：tile → 最强可停留兵力 + 出发兵 */
export interface ReachableCity {
  tile: number;
  from: number;
  strength: number;
  path: number[];
}

export function reachableEmptyCities(
  state: GameState,
  seat: number,
  isTargetCity: (tile: number) => boolean,
  opts: ReachOptions = {},
): Map<number, ReachableCity> {
  const out = new Map<number, ReachableCity>();
  for (let i = 0; i < state.tiles.length; i++) {
    const s = state.tiles[i].soldier;
    if (!s || s.owner !== seat) continue;
    if (!opts.ignoreMovement && !s.hasMovement) continue;
    if (s.isLinked && s.strength <= 1) continue;
    const reach = reachableTiles(state, i, 5000, opts);
    for (const [tile, r] of reach) {
      if (tile === i) continue;
      if (!isTargetCity(tile)) continue;
      const prev = out.get(tile);
      if (!prev || r.strength > prev.strength) {
        out.set(tile, { tile, from: i, strength: r.strength, path: r.path });
      }
    }
  }
  return out;
}

/** 目标格是否被某方控制（有该方兵） */
export function occupiedBy(state: GameState, tile: number, seat: number): boolean {
  const s = state.tiles[tile].soldier;
  return !!s && s.owner === seat && sameTeamOf(state, s.owner, seat);
}
