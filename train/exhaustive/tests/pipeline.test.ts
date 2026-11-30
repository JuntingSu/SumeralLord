import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { initState } from '@dl/shared';
import type { MapFullData } from '@dl/shared';
import { DEFAULT_PARAMS } from '../lib/params.js';
import { hashState } from '../lib/identity.js';
import { LABEL_BAD, LABEL_GOOD, RunStore, type RunMeta } from '../lib/store.js';
import { Scheduler } from '../lib/scheduler.js';
import { heuristicScore } from '../lib/score.js';

const map = JSON.parse(
  fs.readFileSync(new URL('../../eval-maps/map_gl2oah0g.json', import.meta.url), 'utf8'),
) as MapFullData;

function makeRun(extra: Partial<typeof DEFAULT_PARAMS> = {}): { dir: string; store: RunStore } {
  const params = { ...DEFAULT_PARAMS, N: 2, capPos: 8, capDraw: 60, K: 3, seed: 123, ...extra };
  const seats = map.player_list.map((p) => p.seat);
  const rootState = initState({
    map,
    seatAssignments: seats.map((s) => ({ seat: s, playerId: 9000 + s, isAI: false })),
    seed: 'pipe',
    timeSettings: { stepTime: 60, gameTime: 600, additionalTime: 0 },
  }).state;
  const meta: RunMeta = {
    v: 1,
    run: 'test',
    map: { path: 'map', rows: map.row, columns: map.column, seats },
    engine: { rules: 'rules-v2' },
    identity: { v: 1, pointsMax: params.pointsMax, hash: 'sha256-128' },
    score: { v: 1, kind: 'doom+ratio' },
    search: params,
    rootId: 0,
    rootState,
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exhaustive-'));
  return { dir, store: RunStore.create(dir, meta) };
}

describe('枚举流水线', () => {
  it('bootstrap 产出线；重启后节点/边数与重建局面一致', () => {
    const { dir, store } = makeRun({ onLimit: 'request' });
    const sched = new Scheduler(store, store.meta.search, store.meta.search.seed, 1);
    const stats = sched.run(20);

    // 运行中（未重开）也必须能正确重建每个节点——曾因 internNode 预置 parentOf 导致 actOff=0、全部重建回根
    for (let id = 1; id < store.nodeCount; id++) {
      expect(hashState(store.stateOf(id), 1024)).toEqual(store.hashOf(id));
    }

    store.close();

    expect(stats.lines).toBeGreaterThan(0);
    expect(store.edgeCount).toBeGreaterThan(0);
    expect(sched.pendingRequests().length).toBeGreaterThan(0);

    const reopened = RunStore.open(dir);
    expect(reopened.nodeCount).toBe(store.nodeCount);
    expect(reopened.edgeCount).toBe(store.edgeCount);
    expect(reopened.stateOf(reopened.meta.rootId)).toEqual(store.meta.rootState);

    // 每个子节点重放后的身份哈希必须与存储一致
    for (let id = 1; id < reopened.nodeCount; id++) {
      const s = reopened.stateOf(id);
      expect(hashState(s, 1024)).toEqual(reopened.hashOf(id));
    }
  });

  it('人工判「劣」后生成工作项并继续枚举', () => {
    const { dir, store } = makeRun({ onLimit: 'request' });
    const sched = new Scheduler(store, store.meta.search, store.meta.search.seed, 1);
    sched.run(20);
    const pending = sched.pendingRequests();
    expect(pending.length).toBeGreaterThan(0);

    const target = pending[0]!;
    const nodesBefore = store.nodeCount;
    sched.applyHumanLabel(target.node, LABEL_BAD, 'test');
    sched.run(5);
    store.close();

    expect(store.nodeCount).toBeGreaterThan(nodesBefore);
    // 工作项至少产生过一条记录
    expect(store.work.size).toBeGreaterThan(0);

    const reopened = RunStore.open(dir);
    expect(reopened.labelOf(target.node)).toBe(LABEL_BAD);
  });

  it('重开重跑不会重复写同一标签事件（级联幂等）', () => {
    const { dir, store } = makeRun({ onLimit: 'request' });
    const s1 = new Scheduler(store, store.meta.search, store.meta.search.seed, 1);
    s1.run(1);
    const target = s1.pendingRequests()[0]!;
    s1.applyHumanLabel(target.node, LABEL_BAD, 'test');
    s1.run(1);
    store.close();
    const file = path.join(dir, 'events.jsonl');

    const store2 = RunStore.open(dir);
    const s2 = new Scheduler(store2, store2.meta.search, store2.meta.search.seed, 1);
    s2.run(1); // 工作项现在保持 open，会合法地再跑一轮；但不得重复发已有标签
    store2.close();

    const labels = fs
      .readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { k: string; node?: number; v?: number; st?: number })
      .filter((e) => e.k === 'label');
    const keys = labels.map((e) => `${e.node}:${e.v}:${e.st}`);
    expect(new Set(keys).size).toBe(keys.length); // 同一 (node,v,st) 只允许出现一次
  });

  it('onLimit=abandon：撞上限的局面标未定义，不产生任何标注请求', () => {
    const { dir, store } = makeRun({ onLimit: 'abandon' });
    const sched = new Scheduler(store, store.meta.search, store.meta.search.seed, 1);
    sched.run(20);
    store.close();

    const reopened = RunStore.open(dir);
    expect(reopened.meta.search.onLimit).toBe('abandon');
    expect(sched.pendingRequests().length).toBe(0);
    // 至少有一个局面因撞上限被废弃，且没有任何 req 事件
    const events = fs
      .readFileSync(path.join(dir, 'events.jsonl'), 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { k: string; node?: number; by?: string });
    expect(events.some((e) => e.k === 'req')).toBe(false);
    const unb = events.filter((e) => e.k === 'unable');
    expect(unb.length).toBeGreaterThan(0);
    expect(unb.every((e) => e.by === 'auto-limit')).toBe(true);
    expect(reopened.flags[unb[0]!.node!]! & 8).toBeTruthy();
  });

  it('bootstrap 那条线撞上限被标未定义时，根仍会建工作项（否则整段空转）', () => {
    // high=2/low=−2 使代判永不命中：bootstrap 线必然走满 N 回合 → 整条线被标未定义、零标签
    const { store } = makeRun({ N: 1, autoJudgeHigh: 2, autoJudgeLow: -2, onLimit: 'abandon' });
    const sched = new Scheduler(store, store.meta.search, store.meta.search.seed, 1);
    sched.run(1);
    expect(sched.pendingRequests().length).toBe(0);
    expect(store.work.get(store.meta.rootId)).toBeTruthy(); // 关键：根有工作项
    expect(sched.hasWork()).toBe(true);

    const before = store.lineCount;
    sched.run(5);
    expect(store.lineCount).toBeGreaterThan(before); // 还能继续抽新路线
    store.close();
  });

  it('人工判「无法评价」后局面废弃且不再请求', () => {
    const { dir, store } = makeRun({ onLimit: 'request' });
    const sched = new Scheduler(store, store.meta.search, store.meta.search.seed, 1);
    sched.run(20);
    const target = sched.pendingRequests()[0]!;
    sched.applyUnable(target.node, 'test');
    store.close();

    const reopened = RunStore.open(dir);
    expect(reopened.requests.get(target.node)).toBe('closed');
    expect(reopened.labelOf(target.node)).toBe(0);
    expect(reopened.flags[target.node]! & 8).toBeTruthy();
    void dir;
  });
});

describe('占优走法表（winMoves）', () => {
  it('劣节点会补出多个「行动方分数 > high」的子局面并标为优', () => {
    // 底线用「节点自身打分」(parent)，所以在任何局面都能补出走法；标「优」仍要求过 autoJudgeHigh
    const { dir, store } = makeRun({
      onLimit: 'abandon',
      autoJudgeHigh: 0.15,
      winMoves: 3,
      winMovesBar: 'parent',
      winMovesFrom: 0,
      winMovesTo: 12,
      winMovesSamples: 200,
    });
    const sched = new Scheduler(store, store.meta.search, store.meta.search.seed, 1);
    sched.run(40);
    store.close();

    const reopened = RunStore.open(dir);
    const events = fs
      .readFileSync(path.join(dir, 'events.jsonl'), 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { k: string; node?: number; v?: number; added?: number });
    const winEvents = events.filter((e) => e.k === 'win');
    expect(winEvents.length).toBeGreaterThan(0);
    expect(winEvents.some((e) => (e.added ?? 0) > 0)).toBe(true);

    // 抽一个补出过走法的节点：所有子局面的分数都必须高于该节点自身的分数
    const withAdded = winEvents.find((e) => (e.added ?? 0) > 0)!;
    const node = withAdded.node!;
    const state = reopened.stateOf(node);
    const seat = state.currentSeat;
    const high = reopened.meta.search.autoJudgeHigh;
    const parentScore = heuristicScore(state, seat);
    const kids = reopened.childrenOf(node);
    expect(kids.length).toBeGreaterThan(0);
    for (const c of kids) {
      const cs = heuristicScore(reopened.stateOf(c), seat);
      expect(cs).toBeGreaterThan(parentScore);
      // 打过「优」的必须同时过 autoJudgeHigh
      if (reopened.labelOf(c) === LABEL_GOOD) expect(cs).toBeGreaterThan(high);
    }
    expect(reopened.flags[node]! & 32).toBeTruthy(); // FLAG_WIN_EXPANDED
  });
});
