import { describe, expect, it } from 'vitest';
import type { GameState } from '@dl/shared';
import { quickNotW2 } from '../lib/w2/negative.js';
import { createState, putCity, putEmptyCity, putSoldier } from './helpers.js';

function setPoints(st: GameState, seat: number, points: number): void {
  const f = st.forces.find((x) => x.seat === seat);
  if (f) f.points = points;
}

function hasReason(st: GameState, filter: string, mode: 'sound' | 'aggressive' = 'sound'): boolean {
  return quickNotW2(st, 1, 2, { mode }).reasons.some((r) => r.filter === filter);
}

describe('W2 快速负例筛', () => {
  it('筛 1：D 据点无人能贴脸 → NOT W2', () => {
    const st = createState();
    putCity(st, 58, 1, 1, { linked: true });
    putCity(st, 40, 2, 3, { linked: true });
    putSoldier(st, 0, 1, 1, { linked: false, movement: true }); // 离 40 很远，走不到邻格
    const r = quickNotW2(st, 1, 2, { mode: 'sound' });
    expect(r.notW2).toBe(true);
    expect(r.reasons.some((x) => x.filter === 'unreachable-stronghold')).toBe(true);
  });

  it('筛 2：D 有 A 打不到/封不住的 planter，A 覆盖不足 → NOT W2', () => {
    const st = createState();
    putCity(st, 58, 1, 1, { linked: true });
    putCity(st, 40, 2, 3, { linked: true }); // A 31 火力 2，打不掉（避免 W1）
    putSoldier(st, 31, 1, 2, { linked: false, movement: true }); // 贴 40，但火力 2 < 3
    putEmptyCity(st, 18);
    putSoldier(st, 27, 2, 3, { linked: false, movement: false }); // 一步到 18，剩 2
    // A 31 的乐观 reach 只有 2 步，够不到 18/27 邻格
    expect(hasReason(st, 'uncoverable-empty-city')).toBe(true);
  });

  it('筛 3：D 保底点数足以把据点抬到 A 乐观火力之上 → NOT W2', () => {
    const st = createState();
    putCity(st, 58, 1, 1, { linked: true });
    putCity(st, 40, 2, 3, { linked: true });
    putSoldier(st, 22, 1, 5, { linked: false, movement: true }); // 一步到 31，乐观火力 4
    setPoints(st, 2, 2); // D 保底 2 点：40 从 3 抬到 5 > 4
    const r = quickNotW2(st, 1, 2, { mode: 'sound' });
    expect(r.notW2).toBe(true);
    expect(r.reasons.some((x) => x.filter === 'firepower-points')).toBe(true);
  });

  it('筛 6：总资源不够 → NOT W2', () => {
    const st = createState();
    putCity(st, 58, 1, 1, { linked: true });
    putCity(st, 40, 2, 2, { linked: true });
    putCity(st, 41, 2, 2, { linked: true }); // 40/41 相邻，22 一步到 31 可同时威胁
    putSoldier(st, 22, 1, 3, { linked: false, movement: true }); // 乐观火力 2
    const r = quickNotW2(st, 1, 2, { mode: 'sound' });
    expect(r.notW2).toBe(true);
    expect(r.reasons.some((x) => x.filter === 'total-resources')).toBe(true);
  });

  it('已知 W2 正例不应被误杀（sound / aggressive 都不排除）', () => {
    const st = createState();
    putCity(st, 58, 1, 1, { linked: true });
    putCity(st, 40, 2, 1, { linked: true });
    putSoldier(st, 22, 1, 3, { linked: false, movement: true });
    setPoints(st, 1, 1); // A 的 PREPARE 收入
    expect(quickNotW2(st, 1, 2, { mode: 'sound' }).notW2).toBe(false);
    expect(quickNotW2(st, 1, 2, { mode: 'aggressive' }).notW2).toBe(false);
  });
});
