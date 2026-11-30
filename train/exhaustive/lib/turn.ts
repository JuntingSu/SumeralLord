// turn.ts — 随机生成一个合法完整回合（设计文档 §5.2 / §5.3 的抽样原语）
// 抽样定义：
//   行动阶段：候选 = 所有合法 MOVE（目标有非同队兵时由 reducer 自动转攻击）+ 停手
//             等概率；停手 → SWITCH_PHASE
//   加点阶段：候选 = 所有可加点连兵格 + 停手，等概率；选中格后在 [1, 剩余点数] 中均匀取额
// 该定义是「随机走一条合法回合」的具体化；换分布即换本函数。
import { applyIntent, isFullBreak, neighborsOf } from '@dl/shared';
import type { BoardGeometry, GameState, PlayerIntent } from '@dl/shared';
import { randInt, type Rng } from './rng.js';
import { heuristicScore, minSpendAbove } from './score.js';

export interface TurnSample {
  intents: PlayerIntent[];
  state: GameState;
}

function geoOf(state: GameState): BoardGeometry {
  return { rows: state.rows, columns: state.columns, cylindrical: state.cylindrical };
}

function sameTeamOf(state: GameState, a: number, b: number): boolean {
  if (a < 1 || a > 127 || b < 1 || b > 127) return false;
  const fa = state.forces.find((f) => f.seat === a);
  const fb = state.forces.find((f) => f.seat === b);
  return !!fa && !!fb && fa.team === fb.team;
}

function legalMoves(state: GameState, geo: BoardGeometry): PlayerIntent[] {
  const seat = state.currentSeat;
  const out: PlayerIntent[] = [];
  for (let tile = 0; tile < state.tiles.length; tile++) {
    const s = state.tiles[tile].soldier;
    if (!s || s.owner !== seat || !s.hasMovement) continue;
    if (s.isLinked && s.strength === 1) continue;
    for (const nb of neighborsOf(tile, geo)) {
      if (isFullBreak(state.tiles[nb].terrain)) continue; // 全断地形不可进入
      const t = state.tiles[nb].soldier;
      if (t && sameTeamOf(state, seat, t.owner)) continue; // 同队占格不可进入
      out.push({ intentType: 'MOVE', from: tile, to: nb });
    }
  }
  return out;
}

function addPointCells(state: GameState): number[] {
  const seat = state.currentSeat;
  const out: number[] = [];
  for (let i = 0; i < state.tiles.length; i++) {
    const s = state.tiles[i].soldier;
    if (s && s.owner === seat && s.isLinked) out.push(i);
  }
  return out;
}

function apply(state: GameState, seat: number, intent: PlayerIntent): GameState | null {
  const r = applyIntent(state, { actor: { kind: 'PLAYER', seat }, intent });
  return r.ok ? r.state : null;
}

export function randomTurn(start: GameState, rng: Rng, maxIntents: number): TurnSample {
  const seat = start.currentSeat;
  const geo = geoOf(start);
  const intents: PlayerIntent[] = [];
  let cur = start;

  for (let step = 0; step < maxIntents; step++) {
    if (cur.finished || cur.currentSeat !== seat) break;
    let next: GameState | null = null;

    if (cur.phase === 'ACTION') {
      const moves = legalMoves(cur, geo);
      const pick = randInt(rng, moves.length + 1);
      const intent: PlayerIntent =
        pick === moves.length ? { intentType: 'SWITCH_PHASE' } : moves[pick]!;
      next = apply(cur, seat, intent);
      if (next) intents.push(intent);
    } else if (cur.phase === 'ADD_POINT') {
      const cells = addPointCells(cur);
      const points = cur.forces.find((f) => f.seat === seat)?.points ?? 0;
      if (cells.length === 0 || points <= 0 || randInt(rng, cells.length + 1) === cells.length) {
        const intent: PlayerIntent = { intentType: 'SWITCH_PHASE' };
        next = apply(cur, seat, intent);
        if (next) intents.push(intent);
      } else {
        const cell = cells[randInt(rng, cells.length)]!;
        const amount = 1 + randInt(rng, points);
        const intent: PlayerIntent = { intentType: 'ADD_POINT', coordinate: cell, amount };
        next = apply(cur, seat, intent);
        if (next) intents.push(intent);
      }
    } else {
      break;
    }

    if (!next) break;
    cur = next;
  }

  return { intents, state: cur };
}

/**
 * 带锚点的抽样：只生成「分数可能高于 anchor」的完整回合。
 *
 * 依据：打分只依赖总兵力与必死，而加点花费 S 只改变总兵力 → 分数对 S 单调不减。
 * 因此一个行动方案一旦在 S=P 时都过不了锚点，它在任何加点下都过不了 —— 整枝丢掉，
 * 不再为它抽任何一种分配。过线的方案直接抽「够用的花费」，省掉 rejection。
 *
 * 行动阶段的抽样顺序与 randomTurn 完全一致（同样的 randInt 调用），
 * 只是加点阶段改成闭式求解 + 随机分配。
 * 返回 null 表示这个行动方案加什么点都过不了锚点。
 */
export function randomTurnAbove(
  start: GameState,
  rng: Rng,
  maxIntents: number,
  anchor: number,
): TurnSample | null {
  const seat = start.currentSeat;
  const geo = geoOf(start);
  const intents: PlayerIntent[] = [];
  let cur = start;

  // ---- 行动阶段（与 randomTurn 同序）----
  for (let step = 0; step < maxIntents && !cur.finished && cur.currentSeat === seat && cur.phase === 'ACTION'; step++) {
    const moves = legalMoves(cur, geo);
    const pick = randInt(rng, moves.length + 1);
    const intent: PlayerIntent = pick === moves.length ? { intentType: 'SWITCH_PHASE' } : moves[pick]!;
    const next = apply(cur, seat, intent);
    if (!next) break;
    intents.push(intent);
    cur = next;
  }
  const actionCount = intents.length;

  // 没走到加点阶段
  if (cur.finished || cur.currentSeat !== seat) {
    return heuristicScore(cur, seat) > anchor ? { intents, state: cur } : null;
  }
  if (cur.phase !== 'ADD_POINT') {
    // 行动阶段中断（意图数上限 / 应用失败）：与 randomTurn 一致，原样返回（本回合不完整）
    return intents.length > 0 && heuristicScore(cur, seat) > anchor ? { intents, state: cur } : null;
  }

  /**
   * 把回合推到边界。注意：花费恰好等于全部点数时，引擎会在最后一条 ADD_POINT 里
   * 自动结束回合（currentSeat 已切换），此时不需要、也不能再发 SWITCH_PHASE。
   */
  const finish = (st: GameState): GameState | null => {
    if (st.finished || st.currentSeat !== seat) return st;
    const r = applyIntent(st, { actor: { kind: 'PLAYER', seat }, intent: { intentType: 'SWITCH_PHASE' } });
    if (!r.ok) return null;
    intents.push({ intentType: 'SWITCH_PHASE' });
    return r.state;
  };

  const points = cur.forces.find((f) => f.seat === seat)?.points ?? 0;
  const cells = addPointCells(cur);
  if (points <= 0 || cells.length === 0) {
    const done = finish(cur);
    return done && heuristicScore(done, seat) > anchor ? { intents, state: done } : null;
  }

  // ---- 加点阶段：先算「过锚点至少要点几点」----
  const lo = minSpendAbove(cur, seat, anchor, points);
  if (lo < 0) return null; // 这个行动方案怎么加点都过不了
  const spend = lo + randInt(rng, points - lo + 1);

  const counts = new Map<number, number>();
  for (let i = 0; i < spend; i++) {
    const cell = cells[randInt(rng, cells.length)]!;
    counts.set(cell, (counts.get(cell) ?? 0) + 1);
  }
  const addIntents: PlayerIntent[] = [];
  for (const [cell, amount] of counts) addIntents.push({ intentType: 'ADD_POINT', coordinate: cell, amount });

  let st = cur;
  for (const intent of addIntents) {
    const r = applyIntent(st, { actor: { kind: 'PLAYER', seat }, intent });
    if (!r.ok) return null;
    intents.push(intent);
    st = r.state;
  }
  const done = finish(st);
  if (!done) return null;
  return heuristicScore(done, seat) > anchor ? { intents, state: done } : null;
}
