import { describe, expect, it } from 'vitest';
import { applyIntent } from '@dl/shared';
import { w1Check, w1Exact } from '../lib/w1.js';
import { createState, makeRng, putCity, putSoldier } from './helpers.js';

// 9×9，row 4（偶数行）tile 40 = (4,4) 的邻居：
// 41, 39, 31(r3c4), 30(r3c3), 49(r5c4), 48(r5c3)
const A = 40;
const B = 41; // 与 A 相邻
const NB_A_ONLY = 30; // 只贴 A
const NB_B_ONLY = 32; // 只贴 B
const NB_SHARED_1 = 31; // 同时贴 A/B
const NB_SHARED_2 = 49; // 同时贴 A/B

describe('w1Check 基础判定', () => {
  it('单据点：连兵进攻力恰好等于守军 → 有杀', () => {
    const st = createState();
    putCity(st, A, 2, 3);
    putSoldier(st, NB_SHARED_1, 1, 4, { linked: true }); // 进攻力 3
    const r = w1Check(st, 1);
    expect(r.w1).toBe(true);
    expect(r.plans).toHaveLength(1);
    expect(r.plans[0]!.totalPower).toBe(3);
    expect(w1Exact(st, 1).w1).toBe(true);
  });

  it('单据点：火力差 1 → 无杀', () => {
    const st = createState();
    putCity(st, A, 2, 4);
    putSoldier(st, NB_SHARED_1, 1, 4, { linked: true }); // 进攻力 3
    const r = w1Check(st, 1);
    expect(r.w1).toBe(false);
    expect(r.targets[0]!.adjacentPower).toBe(3);
    expect(w1Exact(st, 1).w1).toBe(false);
  });

  it('单据点：多兵接力（失败削血后死亡）', () => {
    const st = createState();
    putCity(st, A, 2, 5);
    putSoldier(st, NB_SHARED_1, 1, 4, { linked: true }); // 3
    putSoldier(st, 39, 1, 2, { linked: false }); // 2
    expect(w1Check(st, 1).w1).toBe(true);
    const ex = w1Exact(st, 1);
    expect(ex.w1).toBe(true);
    // exact 的 witness 线可以真实复现终局
    let cur = st;
    for (const intent of ex.line) {
      const res = applyIntent(cur, { actor: { kind: 'PLAYER', seat: 1 }, intent });
      expect(res.ok).toBe(true);
      cur = res.state;
    }
    expect(cur.finished).toBe(true);
    expect(cur.winningTeam).toBe(1);
  });

  it('兵力 1 连兵始终不能进攻', () => {
    const st = createState();
    putCity(st, A, 2, 1);
    putSoldier(st, NB_SHARED_1, 1, 1, { linked: true, movement: true });
    expect(w1Check(st, 1).w1).toBe(false);
    expect(w1Exact(st, 1).w1).toBe(false);
  });

  it('兵力 1 断兵有 1 点进攻力', () => {
    const st = createState();
    putCity(st, A, 2, 1);
    putSoldier(st, NB_SHARED_1, 1, 1, { linked: false });
    expect(w1Check(st, 1).w1).toBe(true);
    expect(w1Exact(st, 1).w1).toBe(true);
  });

  it('没有移动力的兵不能进攻（turnStart 可重新发放）', () => {
    const st = createState();
    putCity(st, A, 2, 2);
    putSoldier(st, NB_SHARED_1, 1, 3, { linked: false, movement: false });
    expect(w1Check(st, 1).w1).toBe(false);
    expect(w1Check(st, 1, { turnStart: true }).w1).toBe(true);
    expect(w1Exact(st, 1).w1).toBe(false);
    expect(w1Exact(st, 1, { turnStart: true }).w1).toBe(true);
  });

  it('不在 ACTION 阶段 / 不是攻方回合 → 直接 false', () => {
    const st = createState();
    putCity(st, A, 2, 1);
    putSoldier(st, NB_SHARED_1, 1, 3);
    st.phase = 'ADD_POINT';
    expect(w1Check(st, 1).reason).toBe('not-action-phase');
    st.phase = 'ACTION';
    expect(w1Check(st, 2).reason).toBe('not-attacker-turn');
  });
});

describe('w1Check 多据点互不相交', () => {
  it('两个据点各有一个可打掉的兵 → 有杀', () => {
    const st = createState();
    putCity(st, A, 2, 3);
    putCity(st, B, 2, 3);
    putSoldier(st, NB_SHARED_1, 1, 3);
    putSoldier(st, NB_SHARED_2, 1, 3);
    expect(w1Check(st, 1).w1).toBe(true);
    expect(w1Exact(st, 1).w1).toBe(true);
  });

  it('只有一个共享兵，不能同时打两个据点 → 无杀', () => {
    const st = createState();
    putCity(st, A, 2, 3);
    putCity(st, B, 2, 3);
    putSoldier(st, NB_SHARED_1, 1, 3);
    expect(w1Check(st, 1).w1).toBe(false);
    expect(w1Exact(st, 1).w1).toBe(false);
  });

  it('共享兵必须让给更难的据点（分配搜索）', () => {
    const st = createState();
    putCity(st, A, 2, 3);
    putCity(st, B, 2, 4);
    putSoldier(st, NB_SHARED_1, 1, 3); // 共享，火力 3
    putSoldier(st, NB_A_ONLY, 1, 1); // 只贴 A，火力 1
    putSoldier(st, NB_B_ONLY, 1, 3); // 只贴 B，火力 3
    // B 只有 3 + 共享 3 才能到 4；A 用 1+共享 3 也只能到 4。
    // 共享兵被两边同时需要，无解。
    expect(w1Check(st, 1).w1).toBe(false);
    expect(w1Exact(st, 1).w1).toBe(false);
  });

  it('共享兵让给 B，A 用自己的兵 → 有杀', () => {
    const st = createState();
    putCity(st, A, 2, 4);
    putCity(st, B, 2, 3);
    putSoldier(st, NB_SHARED_1, 1, 3); // 共享
    putSoldier(st, NB_A_ONLY, 1, 1); // A 专属，配合共享正好 4
    putSoldier(st, NB_B_ONLY, 1, 3); // B 专属
    const r = w1Check(st, 1);
    expect(r.w1).toBe(true);
    const planA = r.plans.find((p) => p.tile === A)!;
    const planB = r.plans.find((p) => p.tile === B)!;
    expect(planA.attacks.map((a) => a.tile).sort()).toEqual([NB_A_ONLY, NB_SHARED_1].sort());
    expect(planB.attacks.map((a) => a.tile)).toEqual([NB_B_ONLY]);
    expect(w1Exact(st, 1).w1).toBe(true);
  });

  it('三个敌方势力全部清掉才算有杀', () => {
    const st = createState({ seats: [1, 2, 3] });
    putCity(st, A, 2, 1);
    putCity(st, B, 3, 1);
    putSoldier(st, NB_A_ONLY, 1, 1);
    // B 没人贴脸 → 无法清掉 seat 3
    expect(w1Check(st, 1).w1).toBe(false);
    putSoldier(st, NB_B_ONLY, 1, 1);
    expect(w1Check(st, 1).w1).toBe(true);
  });
});

describe('w1Check 与断连级联', () => {
  it('进攻兵死亡引发己方断连：断兵攻击力不变，火力总和仍成立', () => {
    const st = createState();
    // 攻方连兵网络：58(据点) - 49 - 40 - 30
    putCity(st, 58, 1, 1, { linked: true });
    putSoldier(st, 49, 1, 2, { linked: true });
    putSoldier(st, 40, 1, 4, { linked: true }); // 桥，进攻力 3
    putSoldier(st, 30, 1, 2, { linked: true }); // 断连后：断兵 1，进攻力仍为 1
    putCity(st, 31, 2, 4); // 守军 4 = 3 + 1

    const r = w1Check(st, 1);
    expect(r.w1).toBe(true);
    const ex = w1Exact(st, 1);
    expect(ex.w1).toBe(true);
    // 真实线里 40 先失败身死，30 断连后仍以 1 点进攻力补刀
    let cur = st;
    for (const intent of ex.line) {
      const res = applyIntent(cur, { actor: { kind: 'PLAYER', seat: 1 }, intent });
      expect(res.ok).toBe(true);
      cur = res.state;
    }
    expect(cur.finished).toBe(true);
    expect(cur.winningTeam).toBe(1);
  });
});

describe('w1Check 与真实 reducer 搜索随机对拍', () => {
  it('200 个随机局面结果一致', () => {
    const rnd = makeRng(20261129);
    let checked = 0;
    let budget = 0;
    for (let caseNo = 0; caseNo < 200; caseNo++) {
      const st = createState({ rows: 7, columns: 7 });
      const totalTiles = 49;
      const cityCount = 1 + Math.floor(rnd() * 3);
      const used = new Set<number>();
      for (let i = 0; i < cityCount; i++) {
        let tile = Math.floor(rnd() * totalTiles);
        while (used.has(tile)) tile = Math.floor(rnd() * totalTiles);
        used.add(tile);
        putCity(st, tile, 2, 1 + Math.floor(rnd() * 5));
      }
      const attackerCount = Math.floor(rnd() * 10);
      for (let i = 0; i < attackerCount; i++) {
        const tile = Math.floor(rnd() * totalTiles);
        if (st.tiles[tile]!.soldier) continue;
        putSoldier(st, tile, 1, 1 + Math.floor(rnd() * 6), {
          linked: rnd() < 0.5,
          movement: true,
        });
      }

      const r = w1Check(st, 1);
      const ex = w1Exact(st, 1, { maxNodes: 30_000 });
      if (ex.budgetExceeded) {
        budget++;
        continue;
      }
      checked++;
      if (ex.w1 !== r.w1) {
        throw new Error(
          `对拍不一致 case=${caseNo} static=${r.w1} exact=${ex.w1}\n${JSON.stringify(st.tiles.map((t) => t.soldier))}`,
        );
      }
    }
    expect(checked).toBeGreaterThan(150);
    expect(budget).toBeLessThan(30);
  });
});
