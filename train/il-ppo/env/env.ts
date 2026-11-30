// env.ts — il-ppo 训练环境封装（引擎 = packages/shared 权威 reducer，零偏差）
//
// 职责：
//  - initFromLog：解析 v1 对局日志（首行 GAME_START + 意图流）→ initState
//  - observe()：当前决策点观测（候选枚举 + 张量化），供 IL/PPO 共用
//  - step()：应用意图，维护事件历史（最近 EVENT_CAP）/前动作/回合意图计数
//  - 强制终结（il-ppo 技术文档 §6 共识）：GAME_START 起意图数 ≥ 500 步未分胜负 →
//    1v1 连兵数 >2 倍判胜，否则平局（训练与验收同规则）
import { applyIntent, initState } from '@dl/shared';
import type { GameState, PlayerIntent, GameEvent, GameStartMsg } from '@dl/shared';
import type { BoardGeometry } from '@dl/shared';
import { neighborsOf } from '@dl/shared';
import { buildStructure, type StructureInfo } from './structure.js';
import { computeNetworks, clearNetworkCache, type Network } from './networks.js';
import { tensorize, enumCandidates, sortCandidatesLabelFirst, truncateCandidates, type Candidate, type QuantizedObs } from './tensorizer.js';
import { EVENT_CAP, CAND_CAP } from './format.js';

export const FORCED_END_STEPS = 500;

// ---------- 对局日志解析（首行 GAME_START + 其余行意图流，坏行跳过） ----------

export interface ReplayIntent {
  intent: PlayerIntent;
  fromSeat: number;
}

export interface ParsedLogData {
  start: GameStartMsg;
  intents: ReplayIntent[];
}

export function parseLogText(text: string): ParsedLogData | null {
  const lines = text.split('\n').filter((l) => l.trim().length > 0);
  if (lines.length === 0) return null;
  let start: GameStartMsg | null = null;
  const intents: ReplayIntent[] = [];
  lines.forEach((line, i) => {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (i === 0) {
      if (msg.type === 'GAME_START') start = msg as unknown as GameStartMsg;
      return;
    }
    const m = msg as { type?: string; intent?: PlayerIntent; fromSeat?: number };
    if (m.type === 'INTENT_BROADCAST' && m.intent && typeof m.fromSeat === 'number') {
      intents.push({ intent: m.intent, fromSeat: m.fromSeat });
    }
  });
  return start ? { start, intents } : null;
}

export interface ILPPOObs {
  obs: QuantizedObs;
  candidates: Candidate[];
  candCount: number;
  phase: 'ACTION' | 'ADD_POINT';
  seat: number;
  turn: number;
}

export class ILPPOEnv {
  state: GameState;
  geo: BoardGeometry;
  structure: StructureInfo;
  /** 每 tile 邻居列表（构造时一次预计算，供移动 BFS/连兵 BFS 复用，避免每拍重复分配） */
  neighbors: number[][];
  /** 最近事件（最新在前，≤ EVENT_CAP） */
  events: GameEvent[] = [];
  /** 每座次最后意图（跨回合保留） */
  lastIntentBySeat = new Map<number, PlayerIntent>();
  /** 本回合当前行动方已执行意图数（决策点观测不含本拍） */
  turnIntentCount = 0;
  /** 从 GAME_START 起的意图数（强制终结判据） */
  stepCount = 0;

  private constructor(state: GameState) {
    this.state = state;
    this.geo = { rows: state.rows, columns: state.columns, cylindrical: state.cylindrical };
    this.structure = buildStructure(state.rows, state.columns, this.geo, state.tiles.map((t) => t.terrain));
    this.neighbors = Array.from({ length: state.tiles.length }, (_, i) => neighborsOf(i, this.geo));
  }

  /** 从解析日志初始化环境 */
  static fromParsed(parsed: ParsedLogData): ILPPOEnv {
    const { state } = initState({
      map: parsed.start.map,
      seatAssignments: parsed.start.seatAssignments,
      timeSettings: parsed.start.timeSettings,
      seed: parsed.start.seed,
    });
    return new ILPPOEnv(state);
  }

  /** 从对局日志文本初始化（首行 GAME_START + 意图流）；解析失败返回 null */
  static fromLogText(text: string): ILPPOEnv | null {
    const parsed = parseLogText(text);
    if (!parsed) return null;
    return ILPPOEnv.fromParsed(parsed);
  }

  /** 静态构造（PPO 自对弈用：直接给初态） */
  static fromState(state: GameState): ILPPOEnv {
    return new ILPPOEnv(state);
  }

  /** 连兵网络（每帧重算） */
  networks(): Network[] {
    return computeNetworks(this.state, this.geo, this.neighbors);
  }

  /** 当前决策点观测（候选 = 引擎枚举；外部可按标签排序后喂 tensorize） */
  observe(candidates?: Candidate[]): ILPPOObs {
    const all = candidates ?? enumCandidates(this.state, this.geo);
    const cands = truncateCandidates(all, CAND_CAP); // SWITCH 槽固定在末尾，保证不被截断（§5.2）
    const nws = this.networks();
    const { obs, overflow } = tensorize({
      state: this.state,
      geo: this.geo,
      structure: this.structure,
      neighbors: this.neighbors,
      networks: nws,
      events: this.events,
      prevIntent: this.lastIntentBySeat.get(this.state.currentSeat) ?? null,
      candidates: cands,
      turnIntents: this.turnIntentCount,
    });
    void overflow;
    return {
      obs,
      candidates: cands,
      candCount: Math.min(cands.length, CAND_CAP),
      phase: this.state.phase as 'ACTION' | 'ADD_POINT',
      seat: this.state.currentSeat,
      turn: this.state.turn,
    };
  }

  /** 观察 + 标签优先排序（IL 用） */
  observeForLabel(intent: PlayerIntent): ILPPOObs {
    const all = enumCandidates(this.state, this.geo);
    const sorted = sortCandidatesLabelFirst(all, intent);
    return this.observe(sorted);
  }

  /** 应用一条意图；返回 chain（新事件）。意图被拒 → chain 为空数组 */
  step(intent: PlayerIntent, fromSeat: number): GameEvent[] {
    const prevSeat = this.state.currentSeat;
    const r = applyIntent(this.state, {
      actor: { kind: 'PLAYER', seat: fromSeat },
      intent,
    });
    if (r.ok) {
      this.state = r.state;
      this.stepCount += 1;
      // 前动作（仅当前行动方自己的意图记录；SWITCH_PHASE 也算前动作）
      this.lastIntentBySeat.set(fromSeat, intent);
      // 回合意图计数：行动方切换则清零，否则累加
      if (this.state.currentSeat !== prevSeat) this.turnIntentCount = 0;
      else this.turnIntentCount += 1;
      // 事件历史（最新在前）
      for (const ev of r.chain) this.events.unshift(ev);
      if (this.events.length > EVENT_CAP) this.events.length = EVENT_CAP;
      return r.chain;
    }
    return [];
  }

  /**
   * 强制终结判定（§6 共识）：500 步未分胜负 → 1v1 连兵数 >2 倍判其获胜，否则平局。
   * 返回 null = 无需强制终结；否则 { winningSeat, tie }。
   */
  forcedEnd(): { winningSeat: number; tie: boolean } | null {
    if (this.stepCount < FORCED_END_STEPS) return null;
    if (this.state.finished) return null;
    const alive = this.state.forces.filter((f) => f.exists && f.alive);
    if (alive.length !== 2) return null;
    const [a, b] = alive;
    const linkedA = this.linkedCountOf(a.seat);
    const linkedB = this.linkedCountOf(b.seat);
    if (linkedA > linkedB * 2) return { winningSeat: a.seat, tie: false };
    if (linkedB > linkedA * 2) return { winningSeat: b.seat, tie: false };
    return { winningSeat: -1, tie: true };
  }

  private linkedCountOf(seat: number): number {
    let c = 0;
    for (const t of this.state.tiles) {
      if (t.soldier && t.soldier.owner === seat && t.soldier.isLinked) c++;
    }
    return c;
  }

  /** 局末结果：finished 时返回胜方 seat（平局 -1）；未结束返回 null */
  result(): { winningSeat: number; tie: boolean } | null {
    if (!this.state.finished) return null;
    const winners = this.state.winningTeam;
    const alive = this.state.forces.filter((f) => f.exists && f.alive);
    if (winners !== null && alive.length >= 1) {
      const winTeam = winners;
      const winner = alive.find((f) => f.team === winTeam);
      return winner ? { winningSeat: winner.seat, tie: false } : { winningSeat: -1, tie: true };
    }
    return { winningSeat: -1, tie: true };
  }
}

export { clearNetworkCache };
