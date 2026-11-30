import { describe, expect, it } from 'vitest';
import type { GameState } from '@dl/shared';
import { w2Check } from '../lib/w2/w2.js';
import { dRefute } from '../lib/w2/d-refute.js';
import { findDPointRefutation, allocateAPoints } from '../lib/w2/points.js';
import { createState, putCity, putEmptyCity, putSoldier } from './helpers.js';

function setPoints(st: GameState, seat: number, points: number): void {
  const f = st.forces.find((x) => x.seat === seat);
  if (f) f.points = points;
}

/** A 城 58 为锚点；A 兵 22 两步走到 31（贴 D 城 40）；D 只有城 40 */
function basicThreat(): GameState {
  const st = createState();
  putCity(st, 58, 1, 1, { linked: true });
  putCity(st, 40, 2, 1, { linked: true });
  putSoldier(st, 22, 1, 3, { linked: false, movement: true });
  setPoints(st, 1, 1);
  return st;
}

describe('w2Check 基础', () => {
  it('A 贴脸布火，D 无防守 → true', () => {
    const st = basicThreat();
    const r = w2Check(st, 1);
    expect(r.verdict).toBe('true');
    expect(r.witness).toBeTruthy();
    // witness 的 A 回合应至少包含 22→31
    const moves = r.witness!.intents.filter((i) => i.intentType === 'MOVE');
    expect(moves.some((m) => m.intentType === 'MOVE' && m.from === 22 && m.to === 31)).toBe(true);
  });

  it('D 能把空城变成不可杀据点 → 候选被反驳，unknown', () => {
    const st = basicThreat();
    putEmptyCity(st, 10);
    putSoldier(st, 20, 2, 2, { linked: false, movement: false });
    // A 没有兵能有效覆盖 10；A 22 最多走到 11，火力 1，D 有 1 点可加到 2
    const r = w2Check(st, 1);
    expect(r.verdict).toBe('unknown');
    expect(r.refutations?.some((x) => x.kind === 'unkillable-empty-city' || x.kind === 'plant')).toBe(true);
  });

  it('A 已贴空城旁覆盖 → D 的 plant 可被杀 → true', () => {
    const st = basicThreat();
    putEmptyCity(st, 10);
    putSoldier(st, 20, 2, 2, { linked: false, movement: false });
    putSoldier(st, 11, 1, 2, { linked: false, movement: true }); // 贴 10，火力 2
    const r = w2Check(st, 1);
    expect(r.verdict).toBe('true');
  });

  it('D 可反杀，但 A 加点加厚据点能挡住 → true', () => {
    const st = basicThreat();
    putSoldier(st, 49, 2, 1, { linked: false, movement: false }); // 贴 A 城 58
    setPoints(st, 1, 1); // A 可用 1 点
    // 注意：basicThreat 里 A 城 58 只有 1 兵，D 49 火力 1；A 加 1 点到 2 后 D 反杀失败
    const r = w2Check(st, 1);
    expect(r.verdict).toBe('true');
  });

  it('D 反杀火力超过 A 的点数上限 → unknown', () => {
    const st = basicThreat();
    putSoldier(st, 49, 2, 2, { linked: false, movement: false }); // 火力 2
    setPoints(st, 1, 1); // A 最多把城加到 2，D 火力 2 >= 2 仍反杀
    const r = w2Check(st, 1);
    expect(r.verdict).toBe('unknown');
    expect(r.refutations?.some((x) => x.kind === 'counter-kill')).toBe(true);
  });
});

describe('D 的反驳类型', () => {
  it('D 夺回 A 据点后新增据点，使 A 下回合 W1 少一路贴脸 → recapture 反驳', () => {
    const st = createState({ currentSeat: 2 }); // D 回合
    putCity(st, 58, 1, 1, { linked: true }); // A 的另一个据点
    putCity(st, 40, 1, 1, { linked: true }); // A 被夺回的据点
    putCity(st, 20, 2, 1, { linked: true }); // D 唯一据点
    putSoldier(st, 21, 1, 5, { linked: false, movement: false }); // 威胁 D20
    putSoldier(st, 31, 2, 2, { linked: false, movement: true }); // 贴 A40，可夺回

    const r = dRefute(st, 1, 2);
    expect(r.refutation?.kind).toBe('recapture');
    expect(r.refutation?.detail).toContain('A 据点 40');
  });
});

describe('点数求解', () => {
  it('D 单城加点：2 点可把 1 兵城抬到 3，A 火力 2 打不动', () => {
    const st = createState();
    putCity(st, 58, 1, 1, { linked: true });
    putCity(st, 40, 2, 1, { linked: true });
    putSoldier(st, 31, 1, 2, { linked: false, movement: true });
    setPoints(st, 2, 2);
    const r = findDPointRefutation(st, 1, 2);
    expect(r.alloc).toEqual([{ tile: 40, amount: 2 }]);
  });

  it('D 只有 1 点：抬到 2 仍被 A 火力 2 打掉，不构成反驳', () => {
    const st = createState();
    putCity(st, 58, 1, 1, { linked: true });
    putCity(st, 40, 2, 1, { linked: true });
    putSoldier(st, 31, 1, 2, { linked: false, movement: true });
    setPoints(st, 2, 1);
    const r = findDPointRefutation(st, 1, 2);
    expect(r.alloc).toBeNull();
    expect(r.complete).toBe(true);
  });

  it('A 防御优先加点：把 A 城抬到严格超过 D 贴脸火力', () => {
    const st = createState();
    putCity(st, 58, 1, 1, { linked: true });
    putCity(st, 40, 2, 1, { linked: true });
    putSoldier(st, 31, 1, 2, { linked: false, movement: true });
    putSoldier(st, 49, 2, 2, { linked: false, movement: false }); // 贴 A 城 58，火力 2
    setPoints(st, 1, 3);
    const alloc = allocateAPoints(st, 1, 2, 'defense-first');
    const addToHome = alloc.filter((a) => a.tile === 58).reduce((n, a) => n + a.amount, 0);
    expect(addToHome).toBeGreaterThanOrEqual(2); // 1 + 2 = 3 > 2
  });
});
