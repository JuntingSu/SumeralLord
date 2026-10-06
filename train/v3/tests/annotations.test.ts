// annotations.test.ts — 人类加点标注归约：饱和 / +1 序列 / 留点 switch / z=NaN / 容错
import { describe, expect, it } from 'vitest';
import { applyIntent, initState } from '@dl/shared';
import type { GameState, PlayerIntent } from '@dl/shared';
import { questionToSamples, reducePlan, type LabeledQuestion } from '../lib/annotations.js';
import { actionCount, addptSegmentOffset, addptSwitchIndex } from '../lib/actions.js';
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

/** 构造多连兵局面（在空格放 seat1 连兵 + 覆盖点数），保证 plan 与局面一致 */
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

/** 构造 labeled 题目：ACTION 末局面 + 人类方案（points 元数据与局面一致） */
function makeQuestion(intents: PlayerIntent[], opts?: { linked?: number; points?: number; phase?: 'ACTION' | 'ADD_POINT' }): LabeledQuestion {
  const linked = opts?.linked ?? 1;
  const points = opts?.points ?? 1;
  const state = makeRichState(linked, points);
  return {
    id: 'addpoint-test-0001',
    mapId: 'test-map',
    seat: state.currentSeat,
    points,
    phase: opts?.phase ?? 'ACTION',
    position: state,
    addpointPlan: intents,
  };
}

describe('reducePlan 归约（§4.3）', () => {
  it('单兵全量分配 → 饱和单步', () => {
    const linked = freshState().tiles.findIndex((t) => t.soldier?.owner === 1 && t.soldier.isLinked);
    const plan: PlayerIntent[] = [
      { intentType: 'ADD_POINT', coordinate: linked, amount: 1 },
      { intentType: 'ADD_POINT', coordinate: linked, amount: 1 },
    ];
    expect(reducePlan({ points: 2 }, plan)).toEqual([
      { intentType: 'ADD_POINT', coordinate: linked, amount: 2 },
    ]);
  });

  it('分散分配 → 原样序列（已规范序）', () => {
    const linked = makeRichState(2, 5).tiles
      .map((t, i) => ({ t, i }))
      .filter(({ t }) => t.soldier?.owner === 1 && t.soldier.isLinked)
      .map(({ i }) => i);
    expect(linked.length).toBeGreaterThan(1);
    const [a, b] = [linked[0], linked[1]];
    const plan: PlayerIntent[] = [
      { intentType: 'ADD_POINT', coordinate: a, amount: 1 },
      { intentType: 'ADD_POINT', coordinate: b, amount: 1 },
    ];
    expect(reducePlan({ points: 5 }, plan)).toEqual(plan);
  });

  it('留点（plan 含 switch）→ 原样保留，即使单兵', () => {
    const linked = freshState().tiles.findIndex((t) => t.soldier?.owner === 1 && t.soldier.isLinked);
    const plan: PlayerIntent[] = [
      { intentType: 'ADD_POINT', coordinate: linked, amount: 1 },
      { intentType: 'SWITCH_PHASE' },
    ];
    // 只用 1/2 点 → 非单兵全量 → 不归约为饱和
    expect(reducePlan({ points: 2 }, plan)).toEqual(plan);
  });
});

describe('questionToSamples 展开', () => {
  it('单兵全量 → 1 条饱和样本：目标在加点段、π one-hot、z = NaN', () => {
    const q = makeQuestion(
      [
        { intentType: 'ADD_POINT', coordinate: 0, amount: 1 },
        { intentType: 'ADD_POINT', coordinate: 0, amount: 1 },
      ],
      { linked: 1, points: 2 },
    );
    // 找到实际连兵格（据点兵，不一定是 tile 0）
    const state = q.position;
    const linked = state.tiles.findIndex((t) => t.soldier?.owner === state.currentSeat && t.soldier.isLinked);
    q.addpointPlan = [
      { intentType: 'ADD_POINT', coordinate: linked, amount: 1 },
      { intentType: 'ADD_POINT', coordinate: linked, amount: 1 },
    ];
    const samples = questionToSamples(q);
    expect(samples).not.toBeNull();
    expect(samples!.length).toBe(1); // 饱和归约为单步
    const s = samples![0];
    expect(s.phase).toBe('ADD_POINT');
    expect(s.pi.length).toBeGreaterThan(0);
    // 目标动作 = 饱和（加点段内）
    const targetIdx = s.pi.find(([, p]) => p === 1)![0];
    expect(targetIdx).toBeGreaterThanOrEqual(addptSegmentOffset(s.nTiles));
    expect(s.z).toBeNaN();
  });

  it('分散分配 → 逐步 +1 样本，minUnit 规范序在合法列表内', () => {
    const q = makeQuestion([], { linked: 2, points: 5 });
    const state = q.position;
    const linked = state.tiles
      .map((t, i) => ({ t, i }))
      .filter(({ t }) => t.soldier?.owner === state.currentSeat && t.soldier.isLinked)
      .map(({ i }) => i);
    expect(linked.length).toBeGreaterThanOrEqual(2);
    const [a, b] = [linked[0], linked[1]];
    q.addpointPlan = [
      { intentType: 'ADD_POINT', coordinate: a, amount: 1 },
      { intentType: 'ADD_POINT', coordinate: b, amount: 1 },
      { intentType: 'SWITCH_PHASE' },
    ];
    const samples = questionToSamples(q);
    expect(samples).not.toBeNull();
    expect(samples!.length).toBe(3); // +1(a) +1(b) switch
    // 第二条样本的合法列表应包含 b 的 +1（规范序推进后）
    const secondTarget = samples![1].pi.find(([, p]) => p === 1)![0];
    expect(secondTarget).toBeGreaterThanOrEqual(addptSegmentOffset(samples![1].nTiles));
    // 末尾 switch：目标 = 加点切换索引
    const switchTarget = samples![2].pi.find(([, p]) => p === 1)![0];
    expect(switchTarget).toBe(addptSwitchIndex(samples![2].nTiles));
    void actionCount;
  });

  it('空方案 / 非法目标 → null（容错）', () => {
    expect(questionToSamples(makeQuestion([]))).toBeNull();
    // 目标兵不在合法列表（非连兵格）
    const emptyTile = freshState().tiles.findIndex((t) => !t.soldier);
    const q = makeQuestion([{ intentType: 'ADD_POINT', coordinate: emptyTile, amount: 1 }]);
    expect(questionToSamples(q)).toBeNull();
  });
});
