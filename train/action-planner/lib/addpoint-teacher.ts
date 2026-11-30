// ADD_POINT 搜索教师：第一轮补防守缺口（确定性），第二轮在候选对里生成若干分配方案，
// 用行动端 value head 评估“分配后、对手行动”的胜率，选价值最高的方案。
//
// 不读取 v1 的加点标签；价值信号来自当前行动策略的 value 头（或调用方注入的 actionValue）。
import { applyIntent, isStrongholdTerrain, neighborsOf } from '@dl/shared';
import type { GameState } from '@dl/shared';
import { allocationToIntents, buildAddPointContext, type AddPointIntent } from './addpoint.js';
import { heuristicAllocation } from './addpoint-heuristic.js';
import {
  applyAllocationIntents,
  computePairCandidates,
  defenseOnlyAllocation,
  type PairCandidate,
  type TargetMode,
} from './addpoint-pair.js';

export interface SearchTeacherOptions {
  /** 行动端批量价值：给定状态和视角 seat，返回 [-1,1] 胜率。 */
  actionValue?: (states: GameState[], seat: number) => Promise<number[]>;
  /** 方案级价值：直接给“第二轮分配”打分（例如加点 shaping）。优先于 actionValue。 */
  planValue?: (state: GameState, seat: number, allocation: Map<number, number>) => number | Promise<number>;
  /** 每兵最多保留的目标数，缺省 8 */
  maxTargetsPerSoldier?: number;
  /** 目标集合口径，缺省 all（空地块也是“移动目标”） */
  targetMode?: TargetMode;
  /** 最多评估多少个方案（用于昂贵的 planValue，如对手 rollout）；缺省不截断 */
  maxPlans?: number;
  /** 以启发式完整方案为锚点：只有比锚点高出该分数才改选搜索方案；缺省 0（严格更高即改选） */
  anchorMargin?: number;
  /** 是否把启发式完整方案加入候选；缺省 true。蒸馏时设为 false 可保证每阶段都有 pair 标签。 */
  includeAnchor?: boolean;
  /** 第二轮结束后若还有点数，第三轮全部填到“暴露连兵”；缺省 false。 */
  exposedFill?: boolean;
}

export interface TeacherPlan {
  name: string;
  /** 第二轮分配（不含第一轮防守） */
  round2: Map<number, number>;
  /** 每兵被选中的目标对（skip/heuristic 方案可能为空；供蒸馏标签用） */
  choices: Map<number, PairCandidate>;
  /** 第三轮暴露连兵 fill（不属于目标对标签） */
  fill: Map<number, number>;
  /** 第一轮 + 第二轮合并后的完整意图（可直接执行） */
  intents: AddPointIntent[];
  /** 分配后局面的价值（当前 seat 视角） */
  value: number;
  /** 分配后是否进入终局 */
  terminal: boolean;
}

export interface TeacherResult {
  seat: number;
  pointsAtStart: number;
  remainingAfterDefense: number;
  defense: Map<number, number>;
  best: TeacherPlan;
  plans: TeacherPlan[];
  pairCount: number;
}

function sameTeam(state: GameState, a: number, b: number): boolean {
  if (a === b) return true;
  const fa = state.forces.find((force) => force.seat === a);
  const fb = state.forces.find((force) => force.seat === b);
  return !!fa && !!fb && fa.team === fb.team;
}

function mergeAllocations(a: Map<number, number>, b: Map<number, number>): Map<number, number> {
  const out = new Map(a);
  for (const [tile, amount] of b) out.set(tile, (out.get(tile) ?? 0) + amount);
  return out;
}

function terminalValue(state: GameState, seat: number): number | null {
  if (!state.finished || state.winningTeam === null) return null;
  if (state.winningTeam < 0) return 0;
  const force = state.forces.find((item) => item.seat === seat);
  return force && force.team === state.winningTeam ? 1 : -1;
}

interface PlanDraft {
  name: string;
  round2: Map<number, number>;
  choices?: Map<number, PairCandidate>;
  fill?: Map<number, number>;
}

interface GreedyWeights {
  name: string;
  enemy: number;
  stronghold: number;
  frontline: number;
  openness: number;
  close: number;
  defense: number;
}

const GREEDY_WEIGHTS: GreedyWeights[] = [
  { name: 'agg', enemy: 3, stronghold: 2, frontline: 2, openness: 1, close: -1, defense: 0 },
  { name: 'sh', enemy: 1, stronghold: 5, frontline: 1, openness: 0.5, close: -1, defense: 0 },
  { name: 'close', enemy: 1, stronghold: 1, frontline: 1, openness: 0.5, close: -3, defense: 0 },
  { name: 'def', enemy: 0.5, stronghold: 1, frontline: 0.5, openness: 0.2, close: -1, defense: 4 },
];

function pairScore(
  state: GameState,
  seat: number,
  pair: PairCandidate,
  weights: GreedyWeights,
): number {
  const target = state.tiles[pair.targetTile];
  const soldier = target.soldier;
  const enemy = soldier && !sameTeam(state, seat, soldier.owner) ? soldier.strength : 0;
  const stronghold = isStrongholdTerrain(target.terrain) ? 1 : 0;
  const openness = neighborsOf(pair.targetTile, {
    rows: state.rows,
    columns: state.columns,
    cylindrical: state.cylindrical,
  }).some((tile) => {
    const other = state.tiles[tile].soldier;
    return !other || !sameTeam(state, seat, other.owner);
  }) ? 1 : 0;
  return (
    weights.enemy * enemy +
    weights.stronghold * stronghold +
    weights.frontline * (enemy > 0 ? 1 : 0) +
    weights.openness * openness +
    weights.close * pair.x +
    weights.defense * (pair.base)
  );
}

function greedyDraft(
  state: GameState,
  seat: number,
  pairs: PairCandidate[],
  remaining: number,
  weights: GreedyWeights,
  extra: number,
): PlanDraft {
  const perSoldier = new Map<number, PairCandidate[]>();
  for (const pair of pairs) {
    const list = perSoldier.get(pair.soldierTile) ?? [];
    list.push(pair);
    perSoldier.set(pair.soldierTile, list);
  }
  const choices: Array<{ pair: PairCandidate; score: number }> = [];
  for (const list of perSoldier.values()) {
    let best = list[0];
    let bestScore = pairScore(state, seat, best, weights);
    for (const pair of list) {
      const score = pairScore(state, seat, pair, weights);
      if (score > bestScore) {
        best = pair;
        bestScore = score;
      }
    }
    choices.push({ pair: best, score: bestScore });
  }
  choices.sort((a, b) => b.score - a.score || a.pair.x - b.pair.x || a.pair.soldierTile - b.pair.soldierTile);
  const allocation = new Map<number, number>();
  const selected = new Map<number, PairCandidate>();
  let left = remaining;
  for (const { pair } of choices) {
    if (left <= 0) break;
    const want = pair.base + Math.min(extra, pair.maxExtra);
    const use = Math.min(want, left);
    if (use < pair.base) continue; // 连 base 都不够，放弃这个兵
    allocation.set(pair.soldierTile, use);
    selected.set(pair.soldierTile, pair);
    left -= use;
  }
  return { name: `greedy-${weights.name}-extra${extra}`, round2: allocation, choices: selected };
}

function allInDraft(
  state: GameState,
  seat: number,
  pairs: PairCandidate[],
  remaining: number,
  weights: GreedyWeights,
): PlanDraft {
  let best: PairCandidate | null = null;
  let bestScore = -Infinity;
  for (const pair of pairs) {
    const score = pairScore(state, seat, pair, weights);
    if (score > bestScore) {
      best = pair;
      bestScore = score;
    }
  }
  const allocation = new Map<number, number>();
  const selected = new Map<number, PairCandidate>();
  if (best && remaining > 0) {
    const want = best.base + best.maxExtra;
    allocation.set(best.soldierTile, Math.min(want, remaining));
    selected.set(best.soldierTile, best);
  }
  return { name: `allin-${weights.name}`, round2: allocation, choices: selected };
}

function applyRound2(state: GameState, seat: number, allocation: Map<number, number>): GameState {
  let current = applyAllocationIntents(state, seat, allocation);
  if (!current.finished && current.currentSeat === seat && current.phase === 'ADD_POINT') {
    const switched = applyIntent(current, { actor: { kind: 'PLAYER', seat }, intent: { intentType: 'SWITCH_PHASE' } });
    if (switched.ok) current = switched.state;
  }
  return current;
}

/** 第三轮：把剩余点数填到暴露在外的连兵（前线/邻接敌兵/有开口）。 */
export function exposedFill(state: GameState, seat: number): Map<number, number> {
  const ctx = buildAddPointContext(state, seat);
  const remaining = state.forces.find((force) => force.seat === seat)?.points ?? 0;
  const out = new Map<number, number>();
  if (remaining <= 0 || ctx.targetInfo.length === 0) return out;
  const priority = (info: (typeof ctx.targetInfo)[number]): number =>
    info.defenseDeficit * 2 +
    info.attackThreshold +
    (info.frontline ? 3 : 0) +
    (info.isStronghold ? 2 : 0) +
    (info.openness ? 0.5 : 0) +
    info.strength * 0.01;
  let candidates = ctx.targetInfo.filter((info) => info.frontline || info.adjacentHostiles > 0 || info.openness);
  if (candidates.length === 0) candidates = [...ctx.targetInfo];
  candidates = [...candidates].sort((a, b) => priority(b) - priority(a) || a.tile - b.tile);
  const spread = Math.min(4, candidates.length);
  let left = remaining;
  let index = 0;
  while (left > 0) {
    const info = candidates[index % spread];
    out.set(info.tile, (out.get(info.tile) ?? 0) + 1);
    left--;
    index++;
  }
  return out;
}

export async function searchAddPointTeacher(
  state: GameState,
  seat: number,
  options: SearchTeacherOptions,
): Promise<TeacherResult> {
  const pointsAtStart = state.forces.find((force) => force.seat === seat)?.points ?? 0;
  const defense = defenseOnlyAllocation(state, seat);
  const afterDefense = applyAllocationIntents(state, seat, defense);
  if (afterDefense.finished || afterDefense.currentSeat !== seat || afterDefense.phase !== 'ADD_POINT') {
    const intents = allocationToIntents(defense, pointsAtStart);
    const plan: TeacherPlan = {
      name: 'defense-only',
      round2: new Map(),
      choices: new Map(),
      fill: new Map(),
      intents,
      value: terminalValue(afterDefense, seat) ?? 0,
      terminal: afterDefense.finished,
    };
    return {
      seat,
      pointsAtStart,
      remainingAfterDefense: 0,
      defense,
      best: plan,
      plans: [plan],
      pairCount: 0,
    };
  }
  const remaining = afterDefense.forces.find((force) => force.seat === seat)?.points ?? 0;
  const pairResult = computePairCandidates(afterDefense, seat, {
    remaining,
    maxTargetsPerSoldier: options.maxTargetsPerSoldier ?? 8,
    targetMode: options.targetMode ?? 'all',
  });
  const pairs = pairResult.pairs;
  const drafts: PlanDraft[] = [{ name: 'skip', round2: new Map() }];
  // 锚点：当前完整启发式（防守缺口 + 进攻阈值 + 剩余 fill）扣掉第一轮防守后的第二轮部分。
  if (options.includeAnchor !== false) {
    const full = heuristicAllocation(state, seat);
    const residual = new Map<number, number>();
    for (const [tile, amount] of full) {
      const rest = amount - (defense.get(tile) ?? 0);
      if (rest > 0) residual.set(tile, rest);
    }
    drafts.push({ name: 'heuristic-full', round2: residual });
  }
  if (remaining > 0 && pairs.length > 0) {
    for (const weights of GREEDY_WEIGHTS) {
      for (const extra of [0, 2, 4]) {
        drafts.push(greedyDraft(afterDefense, seat, pairs, remaining, weights, extra));
      }
      drafts.push(allInDraft(afterDefense, seat, pairs, remaining, weights));
    }
  }

  // 第三轮：对每个 draft 的剩余点数做暴露连兵 fill。
  if (options.exposedFill) {
    for (const draft of drafts) {
      const post = applyAllocationIntents(afterDefense, seat, draft.round2);
      if (!post.finished && post.currentSeat === seat && post.phase === 'ADD_POINT') {
        const fill = exposedFill(post, seat);
        if (fill.size > 0) draft.fill = fill;
      }
    }
  }

  // 去重（同一分配只评估一次）
  const seen = new Set<string>();
  let unique: PlanDraft[] = [];
  for (const draft of drafts) {
    const key = [...draft.round2.entries()].sort((a, b) => a[0] - b[0]).map(([tile, amount]) => `${tile}:${amount}`).join(',');
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(draft);
  }
  if (options.maxPlans !== undefined) unique = unique.slice(0, options.maxPlans);

  let values: number[] = new Array(unique.length).fill(0);
  let terminals: boolean[] = new Array(unique.length).fill(false);
  if (options.planValue) {
    values = await Promise.all(unique.map((draft) => Promise.resolve(options.planValue!(
      afterDefense,
      seat,
      draft.fill ? mergeAllocations(draft.round2, draft.fill) : draft.round2,
    ))));
  } else if (options.actionValue) {
    const evaluated = unique.map((draft) => ({
      draft,
      state: applyRound2(afterDefense, seat, draft.fill ? mergeAllocations(draft.round2, draft.fill) : draft.round2),
    }));
    const nonTerminal = evaluated.filter((item) => terminalValue(item.state, seat) === null);
    if (nonTerminal.length > 0) {
      const nextSeat = nonTerminal[0].state.currentSeat;
      const batch = await options.actionValue(nonTerminal.map((item) => item.state), nextSeat);
      let index = 0;
      for (let i = 0; i < evaluated.length; i++) {
        const terminal = terminalValue(evaluated[i].state, seat);
        if (terminal !== null) {
          values[i] = terminal;
          terminals[i] = true;
        } else {
          const raw = batch[index++] ?? 0;
          values[i] = nextSeat === seat ? raw : -raw;
        }
      }
    } else {
      for (let i = 0; i < evaluated.length; i++) {
        const terminal = terminalValue(evaluated[i].state, seat);
        if (terminal !== null) {
          values[i] = terminal;
          terminals[i] = true;
        }
      }
    }
  }

  const plans: TeacherPlan[] = unique.map((draft, index) => {
    const fill = draft.fill ?? new Map<number, number>();
    const combined = mergeAllocations(mergeAllocations(defense, draft.round2), fill);
    return {
      name: draft.name,
      round2: draft.round2,
      choices: draft.choices ?? new Map(),
      fill,
      intents: allocationToIntents(combined, pointsAtStart),
      value: values[index],
      terminal: terminals[index],
    };
  });
  let best = plans[0];
  for (const plan of plans) if (plan.value > best.value) best = plan;
  const anchor = plans.find((plan) => plan.name === 'heuristic-full');
  const margin = options.anchorMargin ?? 0;
  if (anchor && best.value <= anchor.value + margin) best = anchor;
  return {
    seat,
    pointsAtStart,
    remainingAfterDefense: remaining,
    defense,
    best,
    plans,
    pairCount: pairs.length,
  };
}
