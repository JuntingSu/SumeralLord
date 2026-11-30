import type { GameEvent, GameState } from '@dl/shared';
import type { PlayerIntent } from '@dl/shared';

export type ActionIntent = Extract<PlayerIntent, { intentType: 'MOVE' | 'ATTACK' | 'SWITCH_PHASE' }>;

export type CandidateKind = 'MOVE' | 'ATTACK' | 'SWITCH_PHASE';

export interface ActionCandidate {
  kind: CandidateKind;
  intent: ActionIntent;
  key: string;
}

export interface ActionPlan {
  intents: ActionIntent[];
  terminalState: GameState;
  score: number;
}

export type ActionTerminalReason =
  | 'EXPLICIT_SWITCH'
  | 'AUTO_SKIP'
  | 'FORCE_CLEAR'
  | 'VICTORY'
  | 'ALREADY_TERMINAL'
  | 'BUDGET';

export interface SearchBudget {
  maxNodes?: number;
  maxDepth?: number;
  maxApplyCalls?: number;
  timeBudgetMs?: number;
}

export interface PlannerDiagnostics {
  mode: 'first-valid' | 'beam' | 'exact-small';
  nodesExpanded: number;
  uniqueStates: number;
  applyCalls: number;
  candidateCount: number;
  backtracks: number;
  commutedPruned: number;
  continuationCalls: number;
  /** beam 前沿的 continuation 叶子估价次数（不计入 applyCalls 预算）。 */
  leafEvaluations: number;
  rejectedCandidates: number;
  maxDepth: number;
  elapsedMs: number;
  searchComplete: boolean;
  budgetExhausted: boolean;
}

export interface PlanTraceStep {
  beforeKey: string;
  intent: ActionIntent;
  chain: GameEvent[];
  afterKey: string;
  candidatesBefore: ActionCandidate[];
  terminal: boolean;
}

export interface ContinuationEvaluation {
  scalarValue: number;
  features: Record<string, number>;
  representativePlan?: PlayerIntent[];
  endState?: GameState;
  complete: boolean;
  source: 'allocation-potential' | 'human' | 'policy' | 'search' | 'critic';
  version: string;
}

export interface AddPointContinuationEvaluator {
  /** `seat` 缺省为 `state.currentSeat`；终局状态必须显式传入，否则视角会跟随已切走的 currentSeat。 */
  evaluate(state: GameState, seat?: number): ContinuationEvaluation;
}

export interface ActionValueFeatures {
  ownStrength: number;
  enemyStrength: number;
  ownLinked: number;
  enemyLinked: number;
  ownMovable: number;
  enemyMovable: number;
  ownStrongholds: number;
  enemyStrongholds: number;
  ownPoints: number;
  ownAddableCount: number;
  ownPressure: number;
  enemyPressure: number;
  scalarValue: number;
}

export interface PlannerObservation {
  state: GameState;
  seat: number;
  prefix: ActionIntent[];
  candidates: ActionCandidate[];
  valueFeatures: ActionValueFeatures;
}

export type PlannerPolicy = (observation: PlannerObservation) => number | Promise<number>;

export interface PolicyModel {
  choose(observation: PlannerObservation): number | Promise<number>;
}

export interface PlanResult {
  intents: ActionIntent[];
  terminalState: GameState;
  terminalReason: ActionTerminalReason;
  trace: PlanTraceStep[];
  valueFeatures: ActionValueFeatures;
  continuation?: ContinuationEvaluation;
  diagnostics: PlannerDiagnostics;
}

export interface PlanOptions {
  mode?: PlannerDiagnostics['mode'];
  budget?: SearchBudget;
  policy?: PlannerPolicy;
  continuation?: AddPointContinuationEvaluator;
  /** 用于 first-valid/beam 的固定动作顺序；默认按 candidate key 升序。 */
  canonicalize?: boolean;
  /** beam 模式的保留宽度，缺省为 8。 */
  beamWidth?: number;
  /**
   * beam 前沿的排序价值。`features`（默认）只看 ACTION 边界特征；
   * `continuation` 会把节点先切到 ADD_POINT 再交给 continuation evaluator 估价，
   * 更接近"停在这里、加点之后值多少"，但每层多做一次叶子估价；
   * `learned` 用注入的 `valueBatch`（结果价值网络）给前沿打分。
   */
  frontierValue?: 'features' | 'continuation' | 'learned';
  /** 批量价值推理（value 头）；`frontierValue: 'learned'` 与 `terminalSelection: 'learned'` 使用。 */
  valueBatch?: (states: GameState[], seat: number) => Promise<number[]>;
  /**
   * 终局计划的选取方式。`heuristic`（默认）用边界特征 + continuation；
   * `learned` 用 value 头在候选终点里选（真正决定输出计划的一步）；
   * `longest` 是消融对照：选 intent 数最多的终点，用来判断"打更长阶段"是否才是收益来源。
   */
  terminalSelection?: 'heuristic' | 'learned' | 'longest';
  /**
   * 搜索预算耗尽且尚未到达 ACTION 边界时，用策略贪心把剩余阶段走完（rollout，不建搜索节点）。
   * 默认关闭；开启后返回的是完整阶段计划，`searchComplete` 仍为 false 表示搜索本身被截断。
   * 补完不受 maxDepth / maxApplyCalls 约束，只受硬上限与规则合法性约束。
   */
  completeAfterBudget?: boolean;
  /** 价值函数权重；未提供时使用可解释默认值。 */
  valueWeights?: Partial<ActionValueWeights>;
}

export interface ActionValueWeights {
  ownStrength: number;
  enemyStrength: number;
  ownLinked: number;
  enemyLinked: number;
  ownMovable: number;
  enemyMovable: number;
  ownStrongholds: number;
  enemyStrongholds: number;
  ownPoints: number;
  ownAddableCount: number;
  ownPressure: number;
  enemyPressure: number;
}
