// mcts.test.ts — v3 原子 MCTS：确定性 / 根决策合法 / 加点阶段完整决策（FakeNet，不依赖 ONNX 模型）
//
// v3 尚无预训练模型文件，故用 FakeNet（固定 logits/value）做纯逻辑单测：
//   - 确定性：同局面同网络同模拟数 → 同动作；
//   - 根决策合法：动作 ∈ 合法动作集，π 覆盖全部合法动作且合计 1；
//   - 加点阶段端到端：FakeNet 偏向饱和 → 根决策 = 饱和 → apply 后点数归零、回合结束。
import { describe, expect, it } from 'vitest';
import { applyIntent, initState } from '@dl/shared';
import type { GameState } from '@dl/shared';
import { actionCount, actionToIntent, legalActionList, saturateActionIndex } from '../lib/actions.js';
import type { NeuralNet, NetworkOutput } from '../lib/nn.js';
import { mctsDecide } from '../lib/mcts.js';
import { makeTestMap } from './helpers.js';

class FakeNet {
  constructor(
    private readonly logits: Float32Array | null = null,
    private readonly v = 0,
  ) {}
  async forward(_state: GameState, enc: { tiles: unknown[] }): Promise<NetworkOutput> {
    const n = actionCount(enc.tiles.length);
    const policy = new Float32Array(n);
    if (this.logits) {
      for (let i = 0; i < Math.min(n, this.logits.length); i++) policy[i] = this.logits[i];
    }
    for (let i = 0; i < n; i++) policy[i] = policy[i] || 0.1; // 默认均匀小值
    return { policy, value: this.v };
  }
}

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

function toAddPoint(state: GameState): GameState {
  const r = applyIntent(state, { actor: { kind: 'PLAYER', seat: state.currentSeat }, intent: { intentType: 'SWITCH_PHASE' } });
  if (!r.ok) throw new Error('switch to ADD_POINT failed');
  return r.state;
}

describe('原子 MCTS（FakeNet）', () => {
  it('确定性：同局面同模拟数 → 同动作（argmax）', async () => {
    const net = new FakeNet() as unknown as NeuralNet;
    const state = freshState();
    const a = await mctsDecide(state, net, { simulations: 60 });
    const b = await mctsDecide(state, net, { simulations: 60 });
    expect(a.action).toBe(b.action);
    expect(a.action).toBeGreaterThanOrEqual(0);
  });

  it('根决策合法：动作 ∈ 合法集，π 覆盖全部合法动作、概率合计 1', async () => {
    const net = new FakeNet() as unknown as NeuralNet;
    const state = freshState();
    const legal = legalActionList(state);
    const r = await mctsDecide(state, net, { simulations: 40 });
    expect(legal).toContain(r.action);
    expect(r.pi.idx).toEqual(legal);
    expect(r.pi.prob.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 6);
    for (const p of r.pi.prob) {
      expect(p).toBeGreaterThanOrEqual(0);
      expect(p).toBeLessThanOrEqual(1);
    }
  });

  it('加点阶段端到端：偏向饱和 → 根决策 = 饱和 → 点数归零、回合结束', async () => {
    const state = toAddPoint(freshState());
    const linked = state.tiles.findIndex((t) => t.soldier?.owner === state.currentSeat && t.soldier.isLinked);
    expect(linked).toBeGreaterThanOrEqual(0);
    // 给饱和动作高 logit（先验主导），其余均匀
    const logits = new Float32Array(actionCount(state.tiles.length)).fill(0.1);
    logits[saturateActionIndex(state.tiles.length, linked)] = 5;
    const net = new FakeNet(logits, 0) as unknown as NeuralNet;
    const r = await mctsDecide(state, net, { simulations: 200 });
    expect(r.action).toBe(saturateActionIndex(state.tiles.length, linked));
    const applied = applyIntent(state, { actor: { kind: 'PLAYER', seat: state.currentSeat }, intent: actionToIntent(state, r.action) });
    expect(applied.ok).toBe(true);
    const seat = state.currentSeat;
    expect(applied.state.forces.find((f) => f.seat === seat)?.points).toBe(0);
    expect(applied.state.currentSeat).not.toBe(seat); // 回合结束
  });

  it('加点阶段：规范序下合法动作仍全部可决策（无崩溃、π 覆盖）', async () => {
    const state = toAddPoint(freshState());
    const net = new FakeNet() as unknown as NeuralNet;
    const legal = legalActionList(state);
    const r = await mctsDecide(state, net, { simulations: 80 });
    expect(r.pi.idx).toEqual(legal);
    expect(legal).toContain(r.action);
  });
});
