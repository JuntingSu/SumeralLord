import type { GameState } from '@dl/shared';
import { enumerateActionCandidates } from './candidates.js';
import { canonicalCandidates } from './commutativity.js';
import { applyPlannerIntent, isActionTerminal, replayActionPlan } from './reducer.js';
import { exactStateKey } from './state-key.js';
import { extractActionValueFeatures, DEFAULT_ACTION_VALUE_WEIGHTS } from './value.js';
import type {
  ActionCandidate,
  ActionIntent,
  ActionPlan,
  ActionValueFeatures,
  PlanOptions,
  PlanResult,
  PlanTraceStep,
  PlannerDiagnostics,
  PlannerObservation,
  PlannerPolicy,
  ContinuationEvaluation,
} from './types.js';

interface SearchNode {
  state: GameState;
  intents: ActionIntent[];
  trace: PlanTraceStep[];
  terminalReason?: PlanResult['terminalReason'];
  policyScore?: number;
  /** 结果价值网络给出的前沿分数（仅 frontierValue: 'learned' 使用）。 */
  learnedValue?: number;
}

interface ScoredTerminal {
  node: SearchNode;
  value: ActionValueFeatures;
  continuation?: ContinuationEvaluation;
}

function now(): number {
  return Date.now();
}

function isBudgetExceeded(startMs: number, diagnostics: PlannerDiagnostics, options: PlanOptions): boolean {
  const budget = options.budget ?? {};
  if (budget.maxNodes !== undefined && diagnostics.nodesExpanded >= budget.maxNodes) return true;
  if (budget.maxApplyCalls !== undefined && diagnostics.applyCalls >= budget.maxApplyCalls) return true;
  if (budget.timeBudgetMs !== undefined && now() - startMs >= budget.timeBudgetMs) return true;
  return false;
}

function terminalValue(
  node: SearchNode,
  seat: number,
  options: PlanOptions,
  diagnostics: PlannerDiagnostics,
  startMs: number,
): ScoredTerminal {
  const value = extractActionValueFeatures(node.state, seat, options.valueWeights);
  const continuation = options.continuation?.evaluate(node.state, seat);
  if (!continuation) return { node, value };
  diagnostics.continuationCalls++;
  return {
    node,
    continuation,
    value: {
      ...value,
      scalarValue: value.scalarValue + continuation.scalarValue,
    },
  };
}

function better(a: ScoredTerminal | null, b: ScoredTerminal): ScoredTerminal {
  if (!a) return b;
  if (b.value.scalarValue !== a.value.scalarValue) return b.value.scalarValue > a.value.scalarValue ? b : a;
  if (b.node.intents.length !== a.node.intents.length) return b.node.intents.length < a.node.intents.length ? b : a;
  const ak = a.node.intents.map((intent) => JSON.stringify(intent)).join('|');
  const bk = b.node.intents.map((intent) => JSON.stringify(intent)).join('|');
  return bk < ak ? b : a;
}

function chooseCandidate(
  observation: PlannerObservation,
  policy: PlannerPolicy | undefined,
): Promise<number> {
  if (!policy) return Promise.resolve(0);
  return Promise.resolve(policy(observation));
}

function terminalReasonForStart(state: GameState, seat: number): PlanResult['terminalReason'] {
  if (state.finished) return 'ALREADY_TERMINAL';
  if (state.currentSeat !== seat || state.phase !== 'ACTION') return 'ALREADY_TERMINAL';
  return 'BUDGET';
}

export async function planAction(start: GameState, options: PlanOptions = {}): Promise<PlanResult> {
  if (start.phase !== 'ACTION' && !start.finished) {
    throw new Error(`action planner requires ACTION state, got ${start.phase}`);
  }
  const seat = start.currentSeat;
  const mode = options.mode ?? 'first-valid';
  const startMs = now();
  const diagnostics: PlannerDiagnostics = {
    mode,
    nodesExpanded: 0,
    uniqueStates: 0,
    applyCalls: 0,
    candidateCount: 0,
    backtracks: 0,
    commutedPruned: 0,
    continuationCalls: 0,
    leafEvaluations: 0,
    rejectedCandidates: 0,
    maxDepth: 0,
    elapsedMs: 0,
    searchComplete: true,
    budgetExhausted: false,
  };
  const visited = new Set<string>();
  let best: ScoredTerminal | null = null;

  const scoreTerminal = (node: SearchNode): void => {
    const scored = terminalValue(node, seat, options, diagnostics, startMs);
    best = better(best, scored);
  };

  /**
   * beam 前沿的排序价值。`features` 只看 ACTION 边界特征；`continuation` 会把节点先切到
   * ADD_POINT 再交给 evaluator，估计"这个前缀如果在此停手、加点之后值多少"。
   * 叶子估价单独计数，不占用 applyCalls 的搜索预算。
   */
  const frontierScore = (node: SearchNode): number => {
    const base = extractActionValueFeatures(node.state, seat, options.valueWeights).scalarValue;
    if (options.frontierValue !== 'continuation' || !options.continuation) return base;
    if (isActionTerminal(node.state, seat)) return base;
    const switched = applyPlannerIntent(node.state, seat, { intentType: 'SWITCH_PHASE' });
    if (!switched.result.ok) return base;
    diagnostics.leafEvaluations++;
    diagnostics.continuationCalls++;
    return options.continuation.evaluate(switched.result.state, seat).scalarValue;
  };

  const startNode: SearchNode = {
    state: start,
    intents: [],
    trace: [],
    terminalReason: terminalReasonForStart(start, seat),
  };
  // 预算耗尽时返回已确认合法的最大前缀；空计划只能在下不了任何一步时出现。
  let partial: SearchNode = startNode;
  const depthLimit = options.budget?.maxDepth;
  if (isActionTerminal(start, seat)) {
    scoreTerminal(startNode);
  } else if (mode === 'first-valid') {
    let node = startNode;
    while (!isActionTerminal(node.state, seat)) {
      diagnostics.nodesExpanded++;
      if ((depthLimit !== undefined && node.intents.length >= depthLimit) || isBudgetExceeded(startMs, diagnostics, options)) {
        diagnostics.searchComplete = false;
        diagnostics.budgetExhausted = true;
        break;
      }
      const candidates = canonicalCandidates(enumerateActionCandidates(node.state));
      diagnostics.candidateCount += candidates.length;
      if (candidates.length === 0) break;
      const features = extractActionValueFeatures(node.state, seat, options.valueWeights);
      const selected = await chooseCandidate({
        state: node.state,
        seat,
        prefix: node.intents,
        candidates,
        valueFeatures: features,
      }, options.policy);
      const preferred = Number.isInteger(selected) && selected >= 0 && selected < candidates.length ? selected : 0;
      let advanced = false;
      // 策略给出的候选若被 reducer 拒绝（例如缓存候选失效），按 canonical 顺序回退到下一个，而不是整段计划作废。
      for (let attempt = 0; attempt < candidates.length; attempt++) {
        const candidate = candidates[(preferred + attempt) % candidates.length];
        diagnostics.applyCalls++;
        const applied = applyPlannerIntent(node.state, seat, candidate.intent);
        if (!applied.result.ok) {
          diagnostics.rejectedCandidates++;
          continue;
        }
        const after = applied.result.state;
        node = {
          state: after,
          intents: [...node.intents, candidate.intent],
          trace: [...node.trace, {
            beforeKey: exactStateKey(node.state),
            intent: candidate.intent,
            chain: applied.result.chain,
            afterKey: exactStateKey(after),
            candidatesBefore: candidates,
            terminal: applied.terminal,
          }],
          terminalReason: applied.terminalReason,
        };
        diagnostics.maxDepth = Math.max(diagnostics.maxDepth, node.intents.length);
        partial = node;
        advanced = true;
        break;
      }
      if (!advanced) {
        diagnostics.backtracks++;
        break;
      }
    }
    if (isActionTerminal(node.state, seat)) scoreTerminal(node);
    else diagnostics.searchComplete = false;
  } else {
    const expand = (node: SearchNode): void => {
      diagnostics.nodesExpanded++;
      diagnostics.uniqueStates = visited.size;
      diagnostics.maxDepth = Math.max(diagnostics.maxDepth, node.intents.length);
      if (isBudgetExceeded(startMs, diagnostics, options)) {
        diagnostics.searchComplete = false;
        diagnostics.budgetExhausted = true;
        return;
      }
      if (isActionTerminal(node.state, seat)) {
        scoreTerminal(node);
        return;
      }
      const key = exactStateKey(node.state);
      if (visited.has(key)) return;
      visited.add(key);
      diagnostics.uniqueStates = visited.size;
      const budgetDepth = options.budget?.maxDepth;
      if (budgetDepth !== undefined && node.intents.length >= budgetDepth) {
        diagnostics.searchComplete = false;
        diagnostics.budgetExhausted = true;
        return;
      }
      const candidates = canonicalCandidates(enumerateActionCandidates(node.state));
      diagnostics.candidateCount += candidates.length;
      for (const candidate of candidates) {
        if (isBudgetExceeded(startMs, diagnostics, options)) {
          diagnostics.searchComplete = false;
          diagnostics.budgetExhausted = true;
          return;
        }
        diagnostics.applyCalls++;
        const applied = applyPlannerIntent(node.state, seat, candidate.intent);
        if (!applied.result.ok) {
          diagnostics.rejectedCandidates++;
          continue;
        }
        const after = applied.result.state;
        const child: SearchNode = {
          state: after,
          intents: [...node.intents, candidate.intent],
          trace: [...node.trace, {
            beforeKey: key,
            intent: candidate.intent,
            chain: applied.result.chain,
            afterKey: exactStateKey(after),
            candidatesBefore: candidates,
            terminal: applied.terminal,
          }],
          terminalReason: applied.terminalReason,
        };
        expand(child);
      }
    };

    if (mode === 'beam') {
      const width = Math.max(1, options.beamWidth ?? 8);
      const useLearnedTerminal = options.terminalSelection === 'learned' && options.valueBatch !== undefined;
      const useLongestTerminal = options.terminalSelection === 'longest';
      const useTerminalOverride = useLearnedTerminal || useLongestTerminal;
      const valueBest: { node: SearchNode | null; score: number } = { node: null, score: -Infinity };
      let frontier = [startNode];
      while (frontier.length > 0 && !isBudgetExceeded(startMs, diagnostics, options)) {
        const next: SearchNode[] = [];
        const levelTerminals: SearchNode[] = [];
        const levelTerminalKeys = new Set<string>();
        let depthBlocked = false;
        for (const node of frontier) {
          if (isActionTerminal(node.state, seat)) {
            scoreTerminal(node);
            continue;
          }
          if (depthLimit !== undefined && node.intents.length >= depthLimit) {
            depthBlocked = true;
            continue;
          }
          diagnostics.nodesExpanded++;
          const key = exactStateKey(node.state);
          if (visited.has(key)) continue;
          visited.add(key);
          const candidates = canonicalCandidates(enumerateActionCandidates(node.state));
          diagnostics.candidateCount += candidates.length;
          const policyChoice = options.policy
            ? await chooseCandidate({
              state: node.state,
              seat,
              prefix: node.intents,
              candidates,
              valueFeatures: extractActionValueFeatures(node.state, seat, options.valueWeights),
            }, options.policy)
            : -1;
          for (let candidateIndex = 0; candidateIndex < candidates.length; candidateIndex++) {
            const candidate = candidates[candidateIndex];
            diagnostics.applyCalls++;
            const applied = applyPlannerIntent(node.state, seat, candidate.intent);
            if (!applied.result.ok) {
              diagnostics.rejectedCandidates++;
              continue;
            }
            const after = applied.result.state;
            const child: SearchNode = {
              state: after,
              intents: [...node.intents, candidate.intent],
              trace: [...node.trace, {
                beforeKey: key,
                intent: candidate.intent,
                chain: applied.result.chain,
                afterKey: exactStateKey(after),
                candidatesBefore: candidates,
                terminal: applied.terminal,
              }],
              terminalReason: applied.terminalReason,
              policyScore: candidateIndex === policyChoice ? 1 : 0,
            };
            diagnostics.maxDepth = Math.max(diagnostics.maxDepth, child.intents.length);
            // 到达 ACTION 边界的子节点先计分：否则它可能被 beam 宽度截掉，永远不进评分。
            if (applied.terminal) {
              scoreTerminal(child);
              if (useTerminalOverride) {
                const terminalKey = exactStateKey(child.state);
                if (!levelTerminalKeys.has(terminalKey)) {
                  levelTerminalKeys.add(terminalKey);
                  levelTerminals.push(child);
                }
              }
              continue;
            }
            next.push(child);
          }
        }
        if (useLongestTerminal && levelTerminals.length > 0) {
          // 消融对照：不调用 value，直接选 intent 数最多的终点（胜负局面仍精确优先）。
          for (const node of levelTerminals) {
            let score: number;
            if (node.state.finished) {
              const force = node.state.forces.find((item) => item.seat === seat);
              const winningTeam = node.state.winningTeam;
              score = !force || winningTeam === null || winningTeam < 0 ? 0 : force.team === winningTeam ? 1000 : -1000;
            } else {
              score = node.intents.length;
            }
            if (score > valueBest.score) { valueBest.node = node; valueBest.score = score; }
          }
        } else if (useLearnedTerminal && levelTerminals.length > 0 && options.valueBatch) {
          // 终局候选由 value 头裁决：一次批量推理，胜负局面用精确结果覆盖。
          try {
            const values = await options.valueBatch(levelTerminals.map((node) => node.state), seat);
            levelTerminals.forEach((node, index) => {
              let score: number;
              if (node.state.finished) {
                const force = node.state.forces.find((item) => item.seat === seat);
                const winningTeam = node.state.winningTeam;
                score = !force || winningTeam === null || winningTeam < 0 ? 0 : force.team === winningTeam ? 1000 : -1000;
              } else {
                score = values[index] ?? -Infinity;
              }
              if (score > valueBest.score) { valueBest.node = node; valueBest.score = score; }
            });
          } catch {
            /* 价值推理失败时保留启发式选择 */
          }
        }
        next.sort((a, b) => {
          const av = extractActionValueFeatures(a.state, seat, options.valueWeights).scalarValue;
          const bv = extractActionValueFeatures(b.state, seat, options.valueWeights).scalarValue;
          return (b.policyScore ?? 0) - (a.policyScore ?? 0) || bv - av || a.intents.length - b.intents.length;
        });
        if (options.frontierValue === 'learned' && options.valueBatch && next.length > 0) {
          // 一次批量推理给整层前沿打分；失败时退回便宜特征排序，不让搜索崩掉。
          try {
            const scores = await options.valueBatch(next.map((node) => node.state), seat);
            next.forEach((node, index) => { node.learnedValue = scores[index] ?? -Infinity; });
            next.sort((a, b) => (b.learnedValue ?? -Infinity) - (a.learnedValue ?? -Infinity)
              || (b.policyScore ?? 0) - (a.policyScore ?? 0)
              || a.intents.length - b.intents.length);
            frontier = next.slice(0, width);
          } catch {
            frontier = next.slice(0, width);
          }
        } else if (options.frontierValue === 'continuation' && options.continuation) {
          // 先用便宜特征截一小批，再用 continuation 重排，避免对全部子节点做叶子估价。
          const poolSize = Math.max(width * 4, width);
          const head = next.slice(0, poolSize);
          head.sort((a, b) => frontierScore(b) - frontierScore(a)
            || (b.policyScore ?? 0) - (a.policyScore ?? 0)
            || a.intents.length - b.intents.length);
          head.push(...next.slice(poolSize));
          frontier = head.slice(0, width);
        } else {
          frontier = next.slice(0, width);
        }
        if (depthBlocked) {
          diagnostics.searchComplete = false;
          diagnostics.budgetExhausted = true;
        }
      }
      const frontierPartial = frontier.find((node) => !isActionTerminal(node.state, seat));
      if (frontierPartial) partial = frontierPartial;
      if (frontier.some((node) => !isActionTerminal(node.state, seat))) {
        diagnostics.searchComplete = false;
        diagnostics.budgetExhausted = true;
      }
      if (valueBest.node !== null) {
        const chosen = valueBest.node;
        const base = extractActionValueFeatures(chosen.state, seat, options.valueWeights);
        const chosenContinuation = options.continuation?.evaluate(chosen.state, seat);
        if (chosenContinuation) {
          diagnostics.continuationCalls++;
          best = {
            node: chosen,
            value: { ...base, scalarValue: base.scalarValue + chosenContinuation.scalarValue },
            continuation: chosenContinuation,
          };
        } else {
          best = { node: chosen, value: base };
        }
      }
    } else {
      expand(startNode);
    }
    if (!best) {
      diagnostics.searchComplete = false;
      diagnostics.budgetExhausted = true;
    }
  }

  // 搜索被预算截断时，从当前最好的非终局节点贪心走完剩余阶段，把这条 rollout 也作为终局候选参与比较；
  // 它不会被无条件采用——只有分数不低于已找到的终局计划时才会胜出。
  if (options.completeAfterBudget && diagnostics.budgetExhausted && !isActionTerminal(partial.state, seat)) {
    while (!isActionTerminal(partial.state, seat)) {
      const candidates = canonicalCandidates(enumerateActionCandidates(partial.state));
      diagnostics.candidateCount += candidates.length;
      if (candidates.length === 0) break;
      const selected = await chooseCandidate({
        state: partial.state,
        seat,
        prefix: partial.intents,
        candidates,
        valueFeatures: extractActionValueFeatures(partial.state, seat, options.valueWeights),
      }, options.policy);
      const preferred = Number.isInteger(selected) && selected >= 0 && selected < candidates.length ? selected : 0;
      let advanced = false;
      for (let attempt = 0; attempt < candidates.length; attempt++) {
        const candidate = candidates[(preferred + attempt) % candidates.length];
        diagnostics.applyCalls++;
        const applied = applyPlannerIntent(partial.state, seat, candidate.intent);
        if (!applied.result.ok) {
          diagnostics.rejectedCandidates++;
          continue;
        }
        const after = applied.result.state;
        partial = {
          state: after,
          intents: [...partial.intents, candidate.intent],
          trace: [...partial.trace, {
            beforeKey: exactStateKey(partial.state),
            intent: candidate.intent,
            chain: applied.result.chain,
            afterKey: exactStateKey(after),
            candidatesBefore: candidates,
            terminal: applied.terminal,
          }],
          terminalReason: applied.terminalReason,
        };
        diagnostics.maxDepth = Math.max(diagnostics.maxDepth, partial.intents.length);
        advanced = true;
        break;
      }
      if (!advanced) {
        diagnostics.backtracks++;
        break;
      }
    }
    if (isActionTerminal(partial.state, seat)) scoreTerminal(partial);
  }

  diagnostics.elapsedMs = now() - startMs;
  const selected = best as ScoredTerminal | null;
  if (selected === null) {
    return {
      intents: partial.intents,
      terminalState: partial.state,
      terminalReason: 'BUDGET',
      trace: partial.trace,
      valueFeatures: extractActionValueFeatures(partial.state, seat, options.valueWeights),
      diagnostics,
    };
  }
  const replay = replayActionPlan(start, seat, selected.node.intents);
  if (!replay.ok) throw new Error(`planner produced invalid plan at ${replay.index}: ${replay.reason}`);
  return {
    intents: selected.node.intents,
    terminalState: replay.state,
    terminalReason: selected.node.terminalReason ?? 'BUDGET',
    trace: selected.node.trace,
    valueFeatures: selected.value,
    continuation: selected.continuation,
    diagnostics,
  };
}
