import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TERRAIN, initState } from '@dl/shared';
import type { GameState, MapFullData } from '@dl/shared';
import { decideByScore, heuristicScore, minSpendAbove, scoreWithSpend } from '../lib/score.js';
import { mulberry32 } from '../lib/rng.js';
import { randomTurn, randomTurnAbove } from '../lib/turn.js';
import { rowState, soldier } from './helpers.js';

const P = TERRAIN.PLAIN;
const C = TERRAIN.CITY;

describe('简易打分', () => {
  it('唯一据点必死 → −1', () => {
    const s = rowState([
      { terrain: C, soldier: soldier(1, 2, true) },
      { terrain: P, soldier: soldier(2, 3, false) },
    ]);
    expect(heuristicScore(s, 1)).toBe(-1);
  });

  it('据点安全 → 兵力比', () => {
    const s = rowState([
      { terrain: C, soldier: soldier(1, 2, true) },
      { terrain: P, soldier: soldier(2, 1, false) },
    ]);
    expect(heuristicScore(s, 1)).toBeCloseTo((2 - 1) / (2 + 1), 10);
  });

  it('多据点只要有一个安全就不是必死', () => {
    const s = rowState([
      { terrain: C, soldier: soldier(1, 1, true) },
      { terrain: P, soldier: soldier(2, 3, false) },
      { terrain: P },
      { terrain: C, soldier: soldier(1, 3, true) },
      { terrain: P },
    ]);
    const v = heuristicScore(s, 1);
    expect(v).not.toBe(-1);
    expect(v).toBeCloseTo((1 + 3 - 3) / (4 + 3), 10);
  });

  it('无据点 → −1', () => {
    const s = rowState([
      { terrain: P, soldier: soldier(1, 5, true) },
      { terrain: P, soldier: soldier(2, 1, true) },
    ]);
    expect(heuristicScore(s, 1)).toBe(-1);
  });

  it('野生兵不计入进攻力', () => {
    const s = rowState([
      { terrain: C, soldier: soldier(1, 1, true) },
      { terrain: P, soldier: soldier(0, 9, false) },
    ]);
    const v = heuristicScore(s, 1);
    expect(v).not.toBe(-1);
    expect(v).toBeCloseTo(1, 10);
  });

  it('到达上限的代判：绝对分超过阈值即给结论', () => {
    const s = rowState(
      [
        { terrain: C, soldier: soldier(1, 30, true) },
        { terrain: P },
        { terrain: P },
        { terrain: P },
        { terrain: C, soldier: soldier(2, 1, true) },
      ],
      { currentSeat: 1 },
    );
    // 视角 = 刚走完的一方 = 对手(1) = 2；score(2) = (1-30)/31 < -0.9 → 胜方 1
    expect(decideByScore(s, 0.9, -0.9)).toEqual({ decided: true, winnerSeat: 1 });
  });

  it('到达上限的代判：差距不足阈值时不给结论', () => {
    const s = rowState(
      [
        { terrain: C, soldier: soldier(1, 3, true) },
        { terrain: P },
        { terrain: C, soldier: soldier(2, 2, true) },
      ],
      { currentSeat: 1 },
    );
    expect(decideByScore(s, 0.9, -0.9).decided).toBe(false);
  });

  it('到达上限的代判：非对称阈值（0.7 / −0.3）', () => {
    const s = rowState(
      [
        { terrain: C, soldier: soldier(1, 2, true) },
        { terrain: P },
        { terrain: P },
        { terrain: P },
        { terrain: C, soldier: soldier(2, 6, true) },
      ],
      { currentSeat: 2 },
    );
    // 视角 = 刚走完的一方 = 对手(2) = 1；score(1) = (2-6)/8 = -0.5 < -0.3 → 胜方 2
    expect(decideByScore(s, 0.7, -0.3)).toEqual({ decided: true, winnerSeat: 2 });
  });

  it('非必死时对双方反称', () => {
    const s = rowState([
      { terrain: C, soldier: soldier(1, 3, true) },
      { terrain: P },
      { terrain: C, soldier: soldier(2, 2, true) },
    ]);
    expect(heuristicScore(s, 1)).toBeCloseTo(-heuristicScore(s, 2), 10);
  });
});

describe('加点闭式（scoreWithSpend / minSpendAbove）', () => {
  const map = JSON.parse(
    fs.readFileSync(new URL('../../eval-maps/map_gl2oah0g.json', import.meta.url), 'utf8'),
  ) as MapFullData;

  function states(n: number): GameState[] {
    const seats = map.player_list.map((p) => p.seat);
    const root = initState({
      map,
      seatAssignments: seats.map((s) => ({ seat: s, playerId: 9000 + s, isAI: false })),
      seed: 'spend',
      timeSettings: { stepTime: 60, gameTime: 600, additionalTime: 0 },
    }).state;
    const rng = mulberry32(4242);
    const out: GameState[] = [root];
    let cur = root;
    for (let i = 0; i < n; i++) {
      const s = randomTurn(cur, rng, 200);
      out.push(s.state);
      cur = s.state;
      if (cur.finished) break;
    }
    return out;
  }

  it('spend=0 与 heuristicScore 完全一致', () => {
    for (const st of states(30)) {
      if (st.finished) continue;
      expect(scoreWithSpend(st, st.currentSeat, 0)).toBe(heuristicScore(st, st.currentSeat));
    }
  });

  it('分数对花费单调不减', () => {
    for (const st of states(30)) {
      if (st.finished) continue;
      const seat = st.currentSeat;
      let prev = -2;
      for (let s = 0; s <= 40; s++) {
        const v = scoreWithSpend(st, seat, s);
        expect(v).toBeGreaterThanOrEqual(prev - 1e-12);
        prev = v;
      }
    }
  });

  it('minSpendAbove 与暴力扫描一致', () => {
    for (const st of states(30)) {
      if (st.finished) continue;
      const seat = st.currentSeat;
      for (const anchor of [-Infinity, -0.5, -0.05, 0, 0.2, 0.4, 0.8]) {
        let brute = -1;
        for (let s = 0; s <= 40; s++) {
          if (scoreWithSpend(st, seat, s) > anchor) {
            brute = s;
            break;
          }
        }
        expect(minSpendAbove(st, seat, anchor, 40)).toBe(brute);
      }
    }
  });

  it('randomTurnAbove 返回的局面必然高于锚点，超不过时返回 null', () => {
    const rng = mulberry32(99);
    let produced = 0;
    let rejected = 0;
    for (const st of states(20)) {
      if (st.finished) continue;
      const seat = st.currentSeat;
      for (let i = 0; i < 40; i++) {
        const sample = randomTurnAbove(st, rng, 200, 0);
        if (!sample) {
          rejected++;
          continue;
        }
        produced++;
        expect(heuristicScore(sample.state, seat)).toBeGreaterThan(0);
      }
      // 锚点 5 不可达 → 必然是 null（不是返回一个不合格的局面）
      for (let i = 0; i < 5; i++) expect(randomTurnAbove(st, rng, 200, 5)).toBeNull();
    }
    expect(produced).toBeGreaterThan(0);
    expect(rejected).toBeGreaterThan(0);
  });
});
