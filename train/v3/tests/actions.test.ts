// actions.test.ts — v3 双相位动作空间：索引布局 / 掩码↔reducer 对拍 / 饱和语义 / minUnit 规范序
import { describe, expect, it } from 'vitest';
import { applyIntent, initState, neighborsOf } from '@dl/shared';
import type { GameState } from '@dl/shared';
import {
  ACTIONS_PER_TILE,
  DIRS_PER_TILE,
  ADDPT_PER_TILE,
  actionCount,
  actionSegmentSize,
  addptSegmentOffset,
  actionToIntent,
  dirActionIndex,
  actionSwitchIndex,
  addOneActionIndex,
  saturateActionIndex,
  addptSwitchIndex,
  intentToAction,
  legalActionList,
  legalMask,
} from '../lib/actions.js';
import { makeTestMap } from './helpers.js';

function freshState(): GameState {
  const map = makeTestMap(5, 5);
  return initState({
    map,
    seatAssignments: [
      { seat: 1, playerId: 900001, isAI: false },
      { seat: 2, playerId: 900002, isAI: false },
    ],
    seed: 'test',
    timeSettings: { stepTime: 30, gameTime: 600, additionalTime: 10 },
  }).state;
}

/** 推进到 seat1 的加点阶段（SWITCH_PHASE）；返回（局面, 可用点数） */
function toAddPoint(state: GameState): { s: GameState; points: number } {
  expect(state.phase).toBe('ACTION');
  const r = applyIntent(state, { actor: { kind: 'PLAYER', seat: state.currentSeat }, intent: { intentType: 'SWITCH_PHASE' } });
  expect(r.ok).toBe(true);
  return { s: r.state, points: r.state.forces.find((f) => f.seat === r.state.currentSeat)?.points ?? 0 };
}

/** 构造多连兵局面：在空格上放 seat1 连兵（手动 isLinked，ADD_POINT 不重算连断），并覆盖点数 */
function makeRichState(linkedCount: number, points: number): GameState {
  let s = freshState();
  const empties = s.tiles.map((t, i) => ({ t, i })).filter(({ t }) => !t.soldier);
  const tiles = [...s.tiles];
  for (let k = 0; k < Math.max(0, linkedCount - 1); k++) {
    const { i } = empties[k];
    tiles[i] = { ...tiles[i], soldier: { owner: 1, strength: 1, isLinked: true, hasMovement: false, counter: 0 } };
  }
  s = { ...s, tiles, forces: s.forces.map((f) => (f.seat === 1 ? { ...f, points } : f)) };
  return s;
}

describe('双相位动作索引布局', () => {
  it('行动段 nTiles×6+1，加点段 nTiles×2+1，总 nTiles×8+2', () => {
    expect(DIRS_PER_TILE).toBe(6);
    expect(ADDPT_PER_TILE).toBe(2);
    expect(ACTIONS_PER_TILE).toBe(8);
    expect(actionSegmentSize(25)).toBe(25 * 6 + 1);
    expect(addptSegmentOffset(25)).toBe(25 * 6 + 1);
    expect(actionCount(25)).toBe(25 * 8 + 2);
    expect(dirActionIndex(1, 0)).toBe(6);
    expect(actionSwitchIndex(25)).toBe(25 * 6);
    expect(addOneActionIndex(25, 0)).toBe(25 * 6 + 1);
    expect(saturateActionIndex(25, 0)).toBe(25 * 6 + 2);
    expect(addptSwitchIndex(25)).toBe(25 * 8 + 1);
  });

  it('actionToIntent：方向 / 行动切换 / +1 / 饱和 / 加点切换', () => {
    const s = freshState();
    const geo = { rows: s.rows, columns: s.columns, cylindrical: s.cylindrical };
    const tile00 = 0;
    const nb = neighborsOf(tile00, geo)[0];
    expect(actionToIntent(s, dirActionIndex(tile00, 0))).toEqual({ intentType: 'MOVE', from: tile00, to: nb });
    expect(actionToIntent(s, actionSwitchIndex(25))).toEqual({ intentType: 'SWITCH_PHASE' });
    expect(actionToIntent(s, addOneActionIndex(25, 3))).toEqual({ intentType: 'ADD_POINT', coordinate: 3, amount: 1 });
    // 饱和：amount = 当前势力剩余点数
    const { s: ap } = toAddPoint(s);
    const pts = ap.forces.find((f) => f.seat === ap.currentSeat)?.points ?? 0;
    expect(pts).toBeGreaterThan(0);
    expect(actionToIntent(ap, saturateActionIndex(25, 3))).toEqual({
      intentType: 'ADD_POINT',
      coordinate: 3,
      amount: pts,
    });
    expect(actionToIntent(ap, addptSwitchIndex(25))).toEqual({ intentType: 'SWITCH_PHASE' });
  });

  it('intentToAction 逆映射：SWITCH_PHASE 按相位选段', () => {
    const s = freshState();
    expect(intentToAction(s, { intentType: 'SWITCH_PHASE' })).toBe(actionSwitchIndex(25));
    const { s: ap } = toAddPoint(s);
    expect(intentToAction(ap, { intentType: 'SWITCH_PHASE' })).toBe(addptSwitchIndex(25));
    expect(intentToAction(s, { intentType: 'MOVE', from: 0, to: neighborsOf(0, { rows: s.rows, columns: s.columns, cylindrical: s.cylindrical })[0] })).toBe(dirActionIndex(0, 0));
  });
});

describe('行动阶段掩码（对拍：掩码合法 → applyIntent 接受）', () => {
  it('开局 ACTION：方向动作全部被 reducer 接受，切换合法', () => {
    const s = freshState();
    const legal = legalActionList(s);
    // 全部在行动段内
    for (const idx of legal) expect(idx).toBeLessThan(actionSegmentSize(s.tiles.length));
    expect(legal).toContain(actionSwitchIndex(s.tiles.length));
    for (const idx of legal) {
      const r = applyIntent(s, { actor: { kind: 'PLAYER', seat: s.currentSeat }, intent: actionToIntent(s, idx) });
      expect(r.ok).toBe(true);
    }
  });

  it('加点阶段：+1/饱和只对连兵格合法，且被 reducer 接受；切换合法', () => {
    const { s: ap } = toAddPoint(freshState());
    const legal = legalActionList(ap);
    expect(legal).toContain(addptSwitchIndex(ap.tiles.length));
    for (const idx of legal) {
      const r = applyIntent(ap, { actor: { kind: 'PLAYER', seat: ap.currentSeat }, intent: actionToIntent(ap, idx) });
      expect(r.ok).toBe(true);
    }
  });
});

describe('minUnit 规范序', () => {
  it('+1 动作要求目标格 ≥ minUnit；饱和/切换不受限', () => {
    const { s: ap } = toAddPoint(makeRichState(2, 5));
    const linkedTiles = ap.tiles
      .map((t, i) => ({ t, i }))
      .filter(({ t }) => t.soldier?.owner === ap.currentSeat && t.soldier.isLinked)
      .map(({ i }) => i);
    expect(linkedTiles.length).toBeGreaterThanOrEqual(2);
    const [min, max] = [Math.min(...linkedTiles), Math.max(...linkedTiles)];
    expect(min).toBeLessThan(max);
    const maskHi = legalMask(ap, max);
    expect(maskHi[addOneActionIndex(ap.tiles.length, min)]).toBe(0); // 低于下界 → 非法
    expect(maskHi[addOneActionIndex(ap.tiles.length, max)]).toBe(1); // 高于/等于下界 → 合法
    expect(maskHi[saturateActionIndex(ap.tiles.length, min)]).toBe(1); // 饱和不受限
    expect(maskHi[addptSwitchIndex(ap.tiles.length)]).toBe(1);
  });
});

describe('饱和语义：加点归零自动结束回合', () => {
  it('饱和动作（amount = 剩余点数）→ 点数归零、回合结束', () => {
    const { s: ap, points } = toAddPoint(freshState());
    const linked = ap.tiles.findIndex((t) => t.soldier?.owner === ap.currentSeat && t.soldier.isLinked);
    const idx = saturateActionIndex(ap.tiles.length, linked);
    const r = applyIntent(ap, { actor: { kind: 'PLAYER', seat: ap.currentSeat }, intent: actionToIntent(ap, idx) });
    expect(r.ok).toBe(true);
    const seat = ap.currentSeat;
    expect(r.state.forces.find((f) => f.seat === seat)?.points).toBe(0);
    expect(r.state.currentSeat).not.toBe(seat); // 回合已切换
    void points;
  });
});
