// opponents.test.ts — 外部对手（v45 / 规则 AI）抽取与胜率移除单测
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  defaultOpponentsState,
  drawOpponentKinds,
  loadOpponents,
  recordOpponentGame,
  saveOpponents,
} from '../lib/opponents.js';

const W = { v45: 0.3, rule: 0.1 }; // 池 = 0.6
const TH = { v45: 0.65, rule: 0.7 };

describe('drawOpponentKinds', () => {
  it('恒有至少一方来自对手池', () => {
    const st = defaultOpponentsState();
    for (let i = 0; i < 5000; i++) {
      const [a, b] = drawOpponentKinds(st, W);
      expect([a, b]).toContain('pool');
    }
  });

  it('对局类型比例接近 6:3:1（池 / v45 / 规则AI）', () => {
    const st = defaultOpponentsState();
    const counts = { pool: 0, v45: 0, rule: 0 };
    const N = 20000;
    for (let i = 0; i < N; i++) {
      const [a, b] = drawOpponentKinds(st, W);
      if (a === b) counts.pool++;
      else if (a === 'v45' || b === 'v45') counts.v45++;
      else counts.rule++;
    }
    expect(counts.pool / N).toBeGreaterThan(0.58);
    expect(counts.pool / N).toBeLessThan(0.62);
    expect(counts.v45 / N).toBeGreaterThan(0.28);
    expect(counts.v45 / N).toBeLessThan(0.32);
    expect(counts.rule / N).toBeGreaterThan(0.08);
    expect(counts.rule / N).toBeLessThan(0.12);
  });

  it('v45 被移除后不再出现，规则 AI 仍按原权重出现', () => {
    const st = defaultOpponentsState();
    st.v45.enabled = false;
    let rule = 0;
    const N = 20000;
    for (let i = 0; i < N; i++) {
      const [a, b] = drawOpponentKinds(st, W);
      expect(a).not.toBe('v45');
      expect(b).not.toBe('v45');
      if (a === 'rule' || b === 'rule') rule++;
    }
    expect(rule / N).toBeGreaterThan(0.08);
    expect(rule / N).toBeLessThan(0.12);
  });

  it('全部外部对手移除后恒为双方池', () => {
    const st = defaultOpponentsState();
    st.v45.enabled = false;
    st.rule.enabled = false;
    for (let i = 0; i < 100; i++) {
      expect(drawOpponentKinds(st, W)).toEqual(['pool', 'pool']);
    }
  });
});

describe('recordOpponentGame', () => {
  it('池侧胜率超阈值即移除 v45（1 局即 100% > 65%）', () => {
    const st = defaultOpponentsState();
    const removed = recordOpponentGame(st, 'v45', true, TH);
    expect(removed).toBe(true);
    expect(st.v45.enabled).toBe(false);
    expect(st.v45.poolGames).toBe(1);
    expect(st.v45.poolWins).toBe(1);
  });

  it('胜率未超阈值不移除', () => {
    const st = defaultOpponentsState();
    for (let i = 0; i < 3; i++) recordOpponentGame(st, 'v45', false, TH);
    expect(recordOpponentGame(st, 'v45', true, TH)).toBe(false); // 1/4 = 25%
    expect(st.v45.enabled).toBe(true);
    expect(st.v45.poolGames).toBe(4);
    expect(st.v45.poolWins).toBe(1);
  });

  it('规则 AI 用独立阈值（70%），互不影响', () => {
    const st = defaultOpponentsState();
    // v45 被移除不影响 rule 统计
    recordOpponentGame(st, 'v45', true, TH);
    for (let i = 0; i < 3; i++) recordOpponentGame(st, 'rule', true, TH); // 3/3 = 100% > 70%
    expect(st.v45.enabled).toBe(false);
    expect(st.rule.enabled).toBe(false);
    expect(st.rule.poolGames).toBe(3);
    expect(st.v45.poolGames).toBe(1);
  });

  it('已移除后不再重复触发移除', () => {
    const st = defaultOpponentsState();
    st.v45.enabled = false;
    const removed = recordOpponentGame(st, 'v45', true, TH);
    expect(removed).toBe(false);
    expect(st.v45.enabled).toBe(false);
  });
});

describe('opponents 持久化', () => {
  it('load/save 往返一致', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'opp-test-'));
    const file = path.join(dir, 'opponents.json');
    const st = defaultOpponentsState();
    st.v45 = { enabled: false, poolWins: 12, poolGames: 20 };
    st.rule = { enabled: true, poolWins: 3, poolGames: 5 };
    saveOpponents(file, st);
    expect(loadOpponents(file)).toEqual(st);
    rmSync(dir, { recursive: true, force: true });
  });

  it('缺失/损坏文件回退默认', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'opp-test-'));
    const file = path.join(dir, 'opponents.json');
    expect(loadOpponents(file)).toEqual(defaultOpponentsState());
    writeFileSync(file, '{broken');
    expect(loadOpponents(file)).toEqual(defaultOpponentsState());
    rmSync(dir, { recursive: true, force: true });
  });
});
