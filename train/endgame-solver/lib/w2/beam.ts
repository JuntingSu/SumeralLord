// beam.ts — A 的动作 beam fallback
//
// 构造式候选覆盖的是“标准套路”；真实 W2 可能要靠一条不太直观的动作链
// （例如先打一个不影响当前威胁的据点、绕路、复合移动）。这里做一个有限宽度的
// best-first 搜索：
//   - 节点 = A 的 ACTION 中间状态；
//   - 每个节点都可以“立即结束 ACTION + 加点”形成一个完整 A 回合；
//   - 由调用方评估该回合能否让 D 无法反驳；
//   - 评分函数只看 W2 相关的静态量：W1 火力裕度、D 可达空城覆盖、D 反杀威胁。
//
// 这是启发式搜索：找到的候选仍要经过完整 dRefute 才会标 true。
import { isFullBreak, linkedCountOf, neighborsOf } from '@dl/shared';
import type { GameState, PlayerIntent } from '@dl/shared';
import type { ACandidate } from './types.js';
import { adjacentPowerAt, allocateAPoints } from './points.js';
import { reachableEmptyCities } from './reach.js';
import {
  canActNow,
  emptyCities,
  enemyStrongholds,
  forceOf,
  geoOf,
  ownStrongholds,
  sameTeamOf,
  w2ProfileKey,
} from './util.js';
import { applyIntentOk, applyPoints, ensureAddPoint, finishTurn } from './turn-ops.js';

export interface BeamOptions {
  /** 总时间预算（ms） */
  maxMs: number;
  /** beam 宽度 */
  width: number;
  /** 最大深度（ACTION 动作数） */
  depth: number;
  /** 每层评估多少个节点的“立即结束” */
  evalPerDepth: number;
  /** 最大展开节点数 */
  maxNodes: number;
}

export const DEFAULT_BEAM_OPTIONS: BeamOptions = {
  maxMs: 50,
  width: 40,
  depth: 8,
  evalPerDepth: 8,
  maxNodes: 2500,
};

export type BeamEval = (candidate: ACandidate) => 'true' | 'refuted' | 'unknown';

export interface BeamResult {
  winner: ACandidate | null;
  nodes: number;
  candidates: number;
  elapsedMs: number;
  timedOut: boolean;
}

interface BeamNode {
  state: GameState;
  intents: PlayerIntent[];
  score: number;
  depth: number;
}

function importantEmptyCities(state: GameState, defenderSeat: number): number[] {
  const emptySet = new Set(emptyCities(state));
  const reach = reachableEmptyCities(state, defenderSeat, (t) => emptySet.has(t), {
    ignoreMovement: true,
  });
  return [...reach.keys()];
}

function scoreNode(state: GameState, attackerSeat: number, defenderSeat: number, empties: number[]): number {
  const aForce = forceOf(state, attackerSeat);
  const dForce = forceOf(state, defenderSeat);
  if (!aForce || !aForce.alive || !dForce || !dForce.alive) return -1e9;

  const aPoints = aForce.points ?? 0;
  const dPoints = (dForce.points ?? 0) + linkedCountOf(state, defenderSeat);

  // W1 威胁裕度（越接近 0/正值越好）
  let minThreat = 1e9;
  for (const c of enemyStrongholds(state, attackerSeat)) {
    const s = state.tiles[c].soldier!.strength;
    const p = adjacentPowerAt(state, c, attackerSeat);
    const margin = p + aPoints - (s + dPoints);
    if (margin < minThreat) minThreat = margin;
  }
  if (minThreat === 1e9) minThreat = 0;

  // D 可达空城覆盖：没被占、旁边也没 A 火力的空城是坏信号
  let uncovered = 0;
  for (const e of empties) {
    const so = state.tiles[e].soldier;
    if (so) continue; // 已被占（A 或 D）
    if (adjacentPowerAt(state, e, attackerSeat) <= 0) uncovered++;
  }

  // D 反杀威胁：D 贴 A 据点的火力 - 守军
  let homePenalty = 0;
  for (const a of ownStrongholds(state, attackerSeat)) {
    const s = state.tiles[a].soldier!.strength;
    const dp = adjacentPowerAt(state, a, defenderSeat);
    if (dp >= s) homePenalty += dp - s + 1;
  }

  return minThreat * 10 - uncovered * 25 - homePenalty * 30;
}

export function childActions(state: GameState, attackerSeat: number): PlayerIntent[] {
  const geo = geoOf(state);
  const out: PlayerIntent[] = [];
  for (let from = 0; from < state.tiles.length; from++) {
    const s = state.tiles[from].soldier;
    if (!s || s.owner !== attackerSeat || !canActNow(s)) continue;
    for (const nb of neighborsOf(from, geo)) {
      if (isFullBreak(state.tiles[nb].terrain)) continue;
      const t = state.tiles[nb].soldier;
      if (t) {
        if (sameTeamOf(state, s.owner, t.owner)) continue;
        out.push({ intentType: 'ATTACK', from, to: nb });
      } else {
        out.push({ intentType: 'MOVE', from, to: nb });
      }
    }
  }
  return out;
}

function endTurnCandidate(
  node: BeamNode,
  attackerSeat: number,
  defenderSeat: number,
  pointMode: 'defense-first' | 'offense-first',
): ACandidate | null {
  const add = ensureAddPoint(node.state, attackerSeat);
  if (!add) return null;
  const points = allocateAPoints(add, attackerSeat, defenderSeat, pointMode);
  const afterPoints = applyPoints(add, attackerSeat, points);
  if (!afterPoints) return null;
  const finished = finishTurn(afterPoints, attackerSeat);
  if (!finished) return null;
  return {
    intents: node.intents,
    points,
    state: finished,
    label: `beam d${node.depth} ${pointMode}`,
  };
}

/**
 * 运行 A 的 beam 搜索。evaluate 返回 true 时立即停止并返回 winner。
 */
export function runBeam(
  state: GameState,
  attackerSeat: number,
  defenderSeat: number,
  evaluate: BeamEval,
  options: Partial<BeamOptions> = {},
): BeamResult {
  const opts: BeamOptions = { ...DEFAULT_BEAM_OPTIONS, ...options };
  const started = Date.now();
  const deadline = started + opts.maxMs;
  const empties = importantEmptyCities(state, defenderSeat);

  let nodes = 0;
  let candidates = 0;
  let timedOut = false;
  let winner: ACandidate | null = null;

  let beam: BeamNode[] = [
    {
      state,
      intents: [],
      score: scoreNode(state, attackerSeat, defenderSeat, empties),
      depth: 0,
    },
  ];
  const seen = new Set<string>([w2ProfileKey(state)]);

  const evalNode = (node: BeamNode): 'true' | 'refuted' | 'unknown' => {
    if (Date.now() >= deadline) {
      timedOut = true;
      return 'unknown';
    }
    for (const pointMode of ['defense-first', 'offense-first'] as const) {
      const cand = endTurnCandidate(node, attackerSeat, defenderSeat, pointMode);
      if (!cand) continue;
      candidates++;
      const r = evaluate(cand);
      if (r === 'true') {
        winner = cand;
        return 'true';
      }
      if (r === 'unknown') return 'unknown';
      if (Date.now() >= deadline) {
        timedOut = true;
        return 'unknown';
      }
    }
    return 'refuted';
  };

  for (let depth = 1; depth <= opts.depth; depth++) {
    if (winner) break;

    // 先评估当前层的 top 节点（包括 depth 0 的初始节点）
    // depth 1 的初始节点已由构造式 pass 候选覆盖，跳过以免重复
    const evalCount = depth === 1 ? 0 : Math.min(opts.evalPerDepth, beam.length);
    for (let i = 0; i < evalCount; i++) {
      const node = beam[i];
      if (!node) break;
      if (Date.now() >= deadline) {
        timedOut = true;
        break;
      }
      const ev = evalNode(node);
      if (ev === 'true') break;
      if (ev === 'unknown') {
        timedOut = true;
        break;
      }
    }
    if (winner || timedOut) break;

    const children: BeamNode[] = [];
    const childSeen = new Set<string>();
    for (const node of beam) {
      if (Date.now() >= deadline || nodes >= opts.maxNodes) {
        timedOut = true;
        break;
      }
      for (const action of childActions(node.state, attackerSeat)) {
        if (Date.now() >= deadline || nodes >= opts.maxNodes) {
          timedOut = true;
          break;
        }
        const next = applyIntentOk(node.state, attackerSeat, action);
        if (!next) continue;
        if (next.currentSeat !== attackerSeat || next.phase !== 'ACTION') continue;
        nodes++;
        const key = w2ProfileKey(next);
        if (seen.has(key) || childSeen.has(key)) continue;
        childSeen.add(key);
        children.push({
          state: next,
          intents: [...node.intents, action],
          score: scoreNode(next, attackerSeat, defenderSeat, empties),
          depth,
        });
      }
      if (timedOut) break;
    }
    if (timedOut) break;

    children.sort((a, b) => b.score - a.score);
    beam = children.slice(0, opts.width);
    if (beam.length === 0) break;
    for (const node of beam) seen.add(w2ProfileKey(node.state));
  }

  return {
    winner,
    nodes,
    candidates,
    elapsedMs: Date.now() - started,
    timedOut: timedOut && !winner,
  };
}
