// 触发器事务引擎：动作 pass（HUMAN 意图）、回合 pass（任意来源）、连锁、延时到期。
// 不再区分 action/world 触发器：动作类条件在动作 pass 求值，回合类条件在回合 pass 求值，
// 同一触发器可同时包含两类条件（回合 pass 会把本事务的动作增量一并作为上下文）。
// 确定性顺序：转换 eventIndex 升序 → priority 降序 → 定义序 → id；单事务总触发上限。
import type { GameEvent, GameState } from '../types.js';
import type {
  PendingTrigger,
  TriggerCondition,
  TriggerDef,
  TriggerDelta,
  TriggerEffect,
  TriggerFilterList,
  TriggerParamRef,
} from './types.js';
import type { WorldTransition } from './types.js';
import type { TransitionCursor } from './delta.js';
import { collectTransitions } from './delta.js';
import type { TriggerConditionEvaluator } from './conditions.js';
import { createConditionEvaluator, hasEventCondition, hasWorldCondition } from './conditions.js';
import { isBoolValueRef, isConditionExprValueRef, isStateValueRef } from './values.js';
import {
  effectBranchPath,
  effectPath,
  effectRefPath,
  forEachEffect,
  walkConditionValues,
} from './walk.js';
import { resolveStatePath } from './state.js';
import { compileTerrainTriggers } from './terrain.js';

export const MAX_TRIGGER_FIRINGS = 512;

export type TriggerBindings = Record<string, TriggerFilterList>;
export type TriggerBoolBindings = Record<string, boolean>;

export interface TriggerExecutor {
  /** 执行单个触发器的全部效果，返回该触发器造成的增量 diff */
  execute(
    trigger: TriggerDef,
    bindings?: TriggerBindings,
    preStateValues?: Record<string, unknown>,
    boolBindings?: TriggerBoolBindings,
  ): TriggerDelta;
  /** 取出该触发器效果内“插入意图”各自造成的增量（已并入 execute 的返回值） */
  takeIntentDeltas(): TriggerDelta[];
}

export interface TriggerTransactionInput {
  state: GameState;
  chain: GameEvent[];
  /** 本意图（已结算）造成的增量 diff */
  intentDelta: TriggerDelta;
  /** 事务开始前（最近意图执行前）的完整状态，供前态引用 */
  beforeState: GameState;
  human: boolean;
  executor: TriggerExecutor;
  /** 事务开始前的阶段/回合游标（用于扫描本链转换） */
  transitionCursor: TransitionCursor;
  /** initState 的初始回合 pass：额外注入 TURN_START(1) */
  init?: boolean;
}

/** 收集触发器里所有前态 gamestate 引用路径，并在排期时解析成值 */
function collectPreStateValues(
  trigger: TriggerDef,
  beforeState: GameState,
): Record<string, unknown> | undefined {
  const paths = new Set<string>();
  /** 递归收集值组件里的前态路径：state 引用、其嵌套 args、条件列表值 args 与列表元素 */
  const walkValue = (value: unknown): void => {
    if (!value || typeof value !== 'object') return;
    if (isConditionExprValueRef(value)) {
      walkCondition(value.condition);
      return;
    }
    if ('gamestate' in value) {
      const obj = value as { gamestate?: unknown; at?: unknown; args?: unknown };
      if (typeof obj.gamestate === 'string' && obj.at === 'before') paths.add(obj.gamestate);
      if (obj.args && typeof obj.args === 'object') {
        for (const arg of Object.values(obj.args)) walkValue(arg);
      }
      return;
    }
    if ('assert' in value) {
      const assert = (value as { assert?: { args?: unknown } }).assert;
      if (assert?.args && typeof assert.args === 'object') {
        for (const arg of Object.values(assert.args)) walkValue(arg);
      }
      return;
    }
    if ('list' in value) {
      const list = (value as { list?: unknown }).list;
      if (Array.isArray(list)) for (const item of list) walkValue(item);
    }
  };
  function walkCondition(cond: TriggerCondition): void {
    walkConditionValues(cond, (ref) => walkValue(ref));
  }
  walkCondition(trigger.when);
  forEachEffect(trigger.effects, (effect) => {
    if (effect.refs) for (const ref of Object.values(effect.refs)) walkValue(ref);
  });
  if (!paths.size) return undefined;
  const out: Record<string, unknown> = {};
  for (const path of paths) {
    const value = resolveStatePath(beforeState, path);
    if (value !== undefined) out[path] = value;
  }
  return Object.keys(out).length ? out : undefined;
}

function evalBoolRef(
  ref: TriggerParamRef,
  evaluator: TriggerConditionEvaluator,
  state: GameState,
  beforeState: GameState,
): boolean {
  if (isBoolValueRef(ref)) return evaluator.evaluateCid(ref.ref_bool) ?? false;
  if (isConditionExprValueRef(ref)) return evaluator.evaluateCondition(ref.condition) ?? false;
  if (isStateValueRef(ref)) {
    const target = ref.at === 'before' ? beforeState : state;
    return resolveStatePath(target, ref.gamestate) === true;
  }
  return false;
}

/**
 * 冻结效果树里的 bool 参数：
 * - A/B 一律在匹配/排期时求值；
 * - if.test 即使接 {gamestate} 也在此时求值（分支结构需要提前确定）；
 * - 其它效果的 {gamestate} bool 参数保持执行时读取，不在这里冻结。
 */
export function collectEffectBoolBindings(
  effects: readonly TriggerEffect[],
  evaluator: TriggerConditionEvaluator,
  state: GameState,
  beforeState: GameState,
): TriggerBoolBindings {
  const out: TriggerBoolBindings = {};
  const walk = (list: readonly TriggerEffect[], prefix: string): void => {
    list.forEach((effect, index) => {
      const path = effectPath(prefix, index);
      if (effect.op === 'if') {
        const test = effect.refs?.test
          ? evalBoolRef(effect.refs.test, evaluator, state, beforeState)
          : effect.test === true;
        out[effectRefPath(path, 'test')] = test;
        walk(test ? effect.then : effect.else ?? [], effectBranchPath(path, test ? 'then' : 'else'));
        return;
      }
      for (const [key, ref] of Object.entries(effect.refs ?? {})) {
        if (isBoolValueRef(ref) || isConditionExprValueRef(ref)) {
          out[effectRefPath(path, key)] = evalBoolRef(ref, evaluator, state, beforeState);
        }
      }
    });
  };
  walk(effects, '');
  return out;
}

interface WorldPassState {
  initialized: boolean;
  lastIndex: number;
  cursor: TransitionCursor;
  /** 已入队过的 触发器:转换 键（跨多次 pass 保留，保证 repeatable 每个转换最多一次） */
  seen: Set<string>;
  /** 已排期的延时触发器 id */
  scheduled: Set<string>;
}

function triggerOrder(state: GameState): Map<string, number> {
  const order = new Map<string, number>();
  state.triggers.forEach((t, i) => order.set(t.id, i));
  return order;
}

/** 引擎使用的全部定义：地形实例触发器在前，地图触发器在后 */
function allDefs(state: GameState): TriggerDef[] {
  return [...compileTerrainTriggers(state), ...state.triggers];
}

/** 地形触发器层级 0，地图触发器层级 1；同一队列地形先结算 */
function tierOf(def: TriggerDef): number {
  return def.terrain ? 0 : 1;
}

/** 队列排序：层级 → 地形(槽位/地块/priority/id) 或 地图(priority/定义序/id) */
function compareDefs(a: TriggerDef, b: TriggerDef, order: Map<string, number>): number {
  const ta = tierOf(a);
  const tb = tierOf(b);
  if (ta !== tb) return ta - tb;
  if (a.terrain && b.terrain) {
    if (a.terrain.slot !== b.terrain.slot) return a.terrain.slot - b.terrain.slot;
    if (a.terrain.tile !== b.terrain.tile) return a.terrain.tile - b.terrain.tile;
    const pa = a.priority ?? 0;
    const pb = b.priority ?? 0;
    if (pa !== pb) return pb - pa;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  }
  const pa = a.priority ?? 0;
  const pb = b.priority ?? 0;
  if (pa !== pb) return pb - pa;
  const oa = order.get(a.id) ?? 0;
  const ob = order.get(b.id) ?? 0;
  if (oa !== ob) return oa - ob;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function sortDefs(defs: TriggerDef[], order: Map<string, number>): TriggerDef[] {
  return [...defs].sort((a, b) => compareDefs(a, b, order));
}

function isEligible(def: TriggerDef, state: GameState, firedThisTx: ReadonlySet<string>): boolean {
  const runtime = state.triggerRuntime;
  if (!runtime) return false;
  if (def.once && (runtime.firedCounts[def.id] ?? 0) > 0) return false;
  if (!def.repeatable && firedThisTx.has(def.id)) return false;
  return true;
}

function scheduleDelay(
  def: TriggerDef,
  state: GameState,
  bindings?: TriggerBindings,
  beforeState?: GameState,
  boolBindings?: TriggerBoolBindings,
): void {
  const runtime = state.triggerRuntime;
  if (!runtime || !def.delay) return;
  if (def.once && (runtime.firedCounts[def.id] ?? 0) > 0) return;
  if (runtime.pending.some((p) => p.triggerId === def.id)) return;
  const pending: PendingTrigger = { triggerId: def.id, serial: runtime.nextSerial++ };
  if (def.terrain) pending.terrain = { ...def.terrain };
  if (def.delay.unit === 'intent') pending.dueIntentSeq = runtime.intentSeq + def.delay.amount;
  else if (def.delay.unit === 'turn') pending.dueTurnSeq = runtime.turnSeq + def.delay.amount;
  else pending.dueRound = state.turn + def.delay.amount;
  if (bindings && Object.keys(bindings).length > 0) pending.filterBindings = bindings;
  if (boolBindings && Object.keys(boolBindings).length > 0) pending.boolBindings = boolBindings;
  const preStateValues = beforeState ? collectPreStateValues(def, beforeState) : undefined;
  if (preStateValues) pending.preStateValues = preStateValues;
  runtime.pending.push(pending);
}

// ---------- 动作 pass ----------

function runActionPass(
  input: TriggerTransactionInput,
  firedThisTx: Set<string>,
  counter: { value: number },
  initialDeltas?: TriggerDelta[],
  /** AI 事务只跑地形触发器动作条件；地图触发器保持原有只响应 HUMAN 意图的语义 */
  terrainOnly = false,
): void {
  const { state, chain, executor } = input;
  const runtime = state.triggerRuntime;
  if (!runtime) return;
  const order = triggerOrder(state);
  // 纯状态触发器（无事件叶子）只在状态监听 pass 求值，避免随每个 delta 重复触发
  const source = allDefs(state).filter((t) => !terrainOnly || t.terrain);
  const defs = sortDefs(source.filter((t) => hasEventCondition(t.when)), order);
  const queue: Array<{ def: TriggerDef; bindings: TriggerBindings; boolBindings: TriggerBoolBindings }> = [];
  const queued = new Set<string>();
  const scheduled = new Set<string>();

  const sortQueue = (): void => {
    queue.sort((a, b) => compareDefs(a.def, b.def, order));
  };

  const enqueueMatching = (delta: TriggerDelta): void => {
    for (const def of defs) {
      if (queued.has(def.id)) continue;
      if (!isEligible(def, state, firedThisTx)) continue;
      const evaluator = createConditionEvaluator(
        def.when,
        { delta, beforeState: input.beforeState },
        firedThisTx,
        state,
      );
      const result = evaluator.evaluate();
      if (!result.pass) continue;
      const boolBindings: TriggerBoolBindings = {
        ...result.boolBindings,
        ...collectEffectBoolBindings(def.effects, evaluator, state, input.beforeState),
      };
      if (def.delay) {
        if (scheduled.has(def.id)) continue;
        scheduleDelay(def, state, result.bindings, input.beforeState, boolBindings);
        scheduled.add(def.id);
        continue;
      }
      queue.push({ def, bindings: result.bindings, boolBindings });
      queued.add(def.id);
    }
    sortQueue();
  };

  for (const delta of initialDeltas ?? [input.intentDelta]) enqueueMatching(delta);

  while (queue.length > 0) {
    if (counter.value >= MAX_TRIGGER_FIRINGS) {
      chain.push({ level: 5, kind: 'TRIGGER_OVERFLOW', transactionSeq: runtime.transactionSeq });
      break;
    }
    const work = queue.shift()!;
    const def = work.def;
    queued.delete(def.id);
    if (!isEligible(def, state, firedThisTx)) continue;

    firedThisTx.add(def.id);
    runtime.firedCounts[def.id] = (runtime.firedCounts[def.id] ?? 0) + 1;
    counter.value += 1;
    chain.push({ level: 5, kind: 'TRIGGER_FIRE', triggerId: def.id });

    const delta = executor.execute(def, work.bindings, undefined, work.boolBindings);
    enqueueMatching(delta);
    if (state.finished) break;
  }
}

// ---------- 回合 pass ----------

interface WorldWork {
  def: TriggerDef;
  transition: WorldTransition;
  bindings: TriggerBindings;
  boolBindings: TriggerBoolBindings;
}

function createWorldPassState(input: TriggerTransactionInput): WorldPassState {
  return {
    initialized: false,
    lastIndex: 0,
    cursor: input.transitionCursor,
    seen: new Set(),
    scheduled: new Set(),
  };
}

function runWorldPass(
  input: TriggerTransactionInput,
  world: WorldPassState,
  firedThisTx: Set<string>,
  counter: { value: number },
  /** 本事务的动作增量：让同一触发器里的动作条件与回合条件可以联合成立 */
  actionDelta?: TriggerDelta,
): void {
  const { state, chain, executor } = input;
  const runtime = state.triggerRuntime;
  if (!runtime) return;
  const order = triggerOrder(state);
  // 只有含回合类条件（或 or 分支里含回合条件）的触发器才需要在回合 pass 里求值，
  // 纯动作触发器已在动作 pass 处理，重复参与会随每个转换重复触发。
  const defs = sortDefs(allDefs(state).filter((t) => hasWorldCondition(t.when)), order);
  const queue: WorldWork[] = [];

  const sortQueue = (): void => {
    queue.sort((a, b) => {
      if (a.transition.eventIndex !== b.transition.eventIndex) {
        return a.transition.eventIndex - b.transition.eventIndex;
      }
      return compareDefs(a.def, b.def, order);
    });
  };

  const workKey = (def: TriggerDef, tx: WorldTransition): string =>
    `${def.id}:${tx.eventIndex}:${tx.kind}:${tx.phase}`;

  const enqueueTransitions = (transitions: WorldTransition[]): void => {
    for (const tx of transitions) {
      for (const def of defs) {
        const key = workKey(def, tx);
        if (world.seen.has(key)) continue;
        if (!isEligible(def, state, firedThisTx)) continue;
        const evaluator = createConditionEvaluator(
          def.when,
          { transition: tx, delta: actionDelta, beforeState: input.beforeState },
          firedThisTx,
          state,
        );
        const result = evaluator.evaluate();
        if (!result.pass) continue;
        const boolBindings: TriggerBoolBindings = {
          ...result.boolBindings,
          ...collectEffectBoolBindings(def.effects, evaluator, state, input.beforeState),
        };
        if (def.delay) {
          if (world.scheduled.has(def.id)) continue;
          scheduleDelay(def, state, result.bindings, input.beforeState, boolBindings);
          world.scheduled.add(def.id);
          continue;
        }
        queue.push({ def, transition: tx, bindings: result.bindings, boolBindings });
        world.seen.add(key);
      }
    }
    sortQueue();
  };

  // 首次扫描整条链；后续只扫描新增事件（延时/触发器效果追加）
  const from = world.initialized ? world.lastIndex : 0;
  const scan = collectTransitions(chain, from, world.cursor);
  runtime.turnSeq += scan.turnSeqDelta;
  world.lastIndex = scan.nextIndex;
  world.cursor = scan.cursor;
  const transitions =
    !world.initialized && input.init
      ? [
          {
            kind: 'TURN_START' as const,
            seat: input.transitionCursor.seat,
            phase: 'PREPARE' as const,
            turn: 1,
            eventIndex: -1,
          },
          ...scan.transitions,
        ]
      : scan.transitions;
  world.initialized = true;
  enqueueTransitions(transitions);

  while (queue.length > 0) {
    if (counter.value >= MAX_TRIGGER_FIRINGS) {
      chain.push({ level: 5, kind: 'TRIGGER_OVERFLOW', transactionSeq: runtime.transactionSeq });
      break;
    }
    const work = queue.shift()!;
    if (!isEligible(work.def, state, firedThisTx)) continue;

    firedThisTx.add(work.def.id);
    runtime.firedCounts[work.def.id] = (runtime.firedCounts[work.def.id] ?? 0) + 1;
    counter.value += 1;
    chain.push({ level: 5, kind: 'TRIGGER_FIRE', triggerId: work.def.id });

    executor.execute(work.def, work.bindings, undefined, work.boolBindings);

    // 回合类触发器内插入的意图也应正常驱动动作类触发器（增量已并入全量 delta，需单独入队）
    const intentDeltas = executor.takeIntentDeltas();
    if (intentDeltas.length > 0) {
      runActionPass(input, firedThisTx, counter, intentDeltas);
      if (state.finished) break;
    }

    const next = collectTransitions(chain, world.lastIndex, world.cursor);
    world.lastIndex = next.nextIndex;
    world.cursor = next.cursor;
    runtime.turnSeq += next.turnSeqDelta;
    enqueueTransitions(next.transitions);
    // 连锁：同一转换重新求值；firedThisTx 已包含刚执行的触发器
    enqueueTransitions([work.transition]);
    if (state.finished) break;
  }
}

// ---------- 状态监听 pass ----------

/**
 * 纯状态触发器（when 里没有事件叶子）：条件从 false 变为 true 时触发一次。
 * 每个事务末尾求值一次；本事务内触发器效果造成的状态变化不再级联重新评估。
 */
function runStateWatchPass(
  input: TriggerTransactionInput,
  firedThisTx: Set<string>,
  counter: { value: number },
): void {
  const { state, chain, executor } = input;
  const runtime = state.triggerRuntime;
  if (!runtime) return;
  const order = triggerOrder(state);
  const defs = sortDefs(allDefs(state).filter((t) => !hasEventCondition(t.when)), order);
  if (defs.length === 0) return;
  const watch = (runtime.stateWatch ??= {});
  const toFire: Array<{ def: TriggerDef; bindings: TriggerBindings; boolBindings: TriggerBoolBindings }> = [];
  for (const def of defs) {
    const prev = watch[def.id] ?? false;
    const evaluator = createConditionEvaluator(
      def.when,
      { beforeState: input.beforeState },
      firedThisTx,
      state,
    );
    const result = evaluator.evaluate();
    const now = result.pass;
    watch[def.id] = now;
    if (!now || prev) continue;
    if (!isEligible(def, state, firedThisTx)) continue;
    const boolBindings: TriggerBoolBindings = {
      ...result.boolBindings,
      ...collectEffectBoolBindings(def.effects, evaluator, state, input.beforeState),
    };
    if (def.delay) {
      scheduleDelay(def, state, result.bindings, input.beforeState, boolBindings);
      continue;
    }
    toFire.push({ def, bindings: result.bindings, boolBindings });
  }
  for (const work of toFire) {
    const def = work.def;
    if (counter.value >= MAX_TRIGGER_FIRINGS) {
      chain.push({ level: 5, kind: 'TRIGGER_OVERFLOW', transactionSeq: runtime.transactionSeq });
      break;
    }
    if (state.finished) break;
    if (!isEligible(def, state, firedThisTx)) continue;
    firedThisTx.add(def.id);
    runtime.firedCounts[def.id] = (runtime.firedCounts[def.id] ?? 0) + 1;
    counter.value += 1;
    chain.push({ level: 5, kind: 'TRIGGER_FIRE', triggerId: def.id });
    const delta = executor.execute(def, work.bindings, undefined, work.boolBindings);
    // 效果内插入的意图仍按现有规则驱动动作类触发器（不属于状态监听的级联）
    const intentDeltas = executor.takeIntentDeltas();
    if (intentDeltas.length > 0) {
      runActionPass({ ...input, intentDelta: delta }, firedThisTx, counter, intentDeltas);
    }
  }
}

// ---------- 延时到期 ----------

function isDue(p: PendingTrigger, state: GameState): boolean {
  const runtime = state.triggerRuntime;
  if (!runtime) return false;
  if (p.dueIntentSeq !== undefined && runtime.intentSeq >= p.dueIntentSeq) return true;
  if (p.dueTurnSeq !== undefined && runtime.turnSeq >= p.dueTurnSeq) return true;
  if (p.dueRound !== undefined && state.turn >= p.dueRound) return true;
  return false;
}

/** 执行本事务到期的延时触发器；返回是否有执行。允许在 AI 事务执行。 */
function runDueDelays(
  input: TriggerTransactionInput,
  firedThisTx: Set<string>,
  counter: { value: number },
): boolean {
  const { state, chain, executor } = input;
  const runtime = state.triggerRuntime;
  if (!runtime) return false;
  const due = runtime.pending
    .filter((p) => isDue(p, state))
    .sort((a, b) => {
      const ta = a.terrain ? 0 : 1;
      const tb = b.terrain ? 0 : 1;
      if (ta !== tb) return ta - tb;
      if (a.terrain && b.terrain) {
        if (a.terrain.slot !== b.terrain.slot) return a.terrain.slot - b.terrain.slot;
        if (a.terrain.tile !== b.terrain.tile) return a.terrain.tile - b.terrain.tile;
      }
      return a.serial - b.serial;
    });
  if (due.length === 0) return false;
  if (counter.value >= MAX_TRIGGER_FIRINGS) {
    chain.push({ level: 5, kind: 'TRIGGER_OVERFLOW', transactionSeq: runtime.transactionSeq });
    return false;
  }
  const dueSerials = new Set(due.map((p) => p.serial));
  runtime.pending = runtime.pending.filter((p) => !dueSerials.has(p.serial));
  const byId = new Map(allDefs(state).map((t) => [t.id, t]));

  let executed = false;
  for (const pending of due) {
    if (state.finished) break;
    if (counter.value >= MAX_TRIGGER_FIRINGS) {
      chain.push({ level: 5, kind: 'TRIGGER_OVERFLOW', transactionSeq: runtime.transactionSeq });
      break;
    }
    const def = byId.get(pending.triggerId);
    if (!def) continue;
    if (def.once && (runtime.firedCounts[def.id] ?? 0) > 0) continue;

    firedThisTx.add(def.id);
    runtime.firedCounts[def.id] = (runtime.firedCounts[def.id] ?? 0) + 1;
    counter.value += 1;
    executed = true;
    chain.push({ level: 5, kind: 'TRIGGER_FIRE', triggerId: def.id });

    const delta = executor.execute(
      def,
      pending.filterBindings,
      pending.preStateValues,
      pending.boolBindings ?? {},
    );
    const intentDeltas = executor.takeIntentDeltas();
    // 玩家事务内，延时效果可继续触发动作类；AI 事务内只有“插入意图”会驱动动作类
    if (input.human) {
      runActionPass({ ...input, intentDelta: delta }, firedThisTx, counter);
    } else if (intentDeltas.length > 0) {
      runActionPass({ ...input, intentDelta: delta }, firedThisTx, counter, intentDeltas);
    }
  }
  return executed;
}

/** 每次 applyIntent（triggerMode 且意图成功）或 initState 调用一次 */
export function runTriggerTransaction(input: TriggerTransactionInput): void {
  const runtime = input.state.triggerRuntime;
  if (!runtime) return;
  runtime.transactionSeq += 1;
  if (input.human) runtime.intentSeq += 1;
  const firedThisTx = new Set<string>();
  const counter = { value: 0 };

  if (input.human) runActionPass(input, firedThisTx, counter);
  else runActionPass(input, firedThisTx, counter, undefined, true);
  if (input.state.finished) return;

  const world = createWorldPassState(input);
  // 动作类条件仍只为 HUMAN 意图触发；回合 pass 里一并提供本事务的动作增量，供两类条件联合判定
  runWorldPass(input, world, firedThisTx, counter, input.human ? input.intentDelta : undefined);

  let guard = 0;
  while (!input.state.finished && guard++ < 32) {
    const executed = runDueDelays(input, firedThisTx, counter);
    if (!executed) break;
    runWorldPass(input, world, firedThisTx, counter);
  }

  if (!input.state.finished) runStateWatchPass(input, firedThisTx, counter);
}
