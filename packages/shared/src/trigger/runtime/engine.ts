// 触发器事务引擎（§10.3）：动作 pass / 回合 pass / 状态监听 / 延时到期。
// 确定性顺序：地形优先 → priority 降序 → 定义序 → id；单事务触发上限保留。
import type { GameEvent, GameState } from '../../game/types.js';
import type { TerrainCatalog } from '../../terrain-catalog.js';
import type { ComponentNode, PendingTriggerV4, TriggerDeltaV4, ValueResult, WorldTransitionV4 } from '../model.js';
import { getComponent } from '../spec/registry.js';
import { isMacroInstance } from '../serialize.js';
import { walkComponent } from '../validate/context.js';
import type { CompiledTrigger, RuntimeServices, TriggerEvalContext } from './context.js';
import { evaluateConditionNode } from './conditions.js';
import { executeEffectList } from './effects.js';
import { collectTransitions, type TransitionCursor } from './transitions.js';
import { evaluateValueNode } from './values.js';

export const MAX_TRIGGER_FIRINGS = 512;

const SERVICES: RuntimeServices = {
  evaluateValue: (node, ctx, expected) => evaluateValueNode(node, ctx, expected),
  evaluateCondition: (node, ctx, mode) => evaluateConditionNode(node, ctx, mode),
  executeEffects: (effects, ctx) => executeEffectList(effects, ctx),
};

export interface TriggerExecutorV4 {
  /** 执行触发器全部效果；frozen 为匹配时冻结的 cid 值 */
  execute(trigger: CompiledTrigger, frozen?: ReadonlyMap<string, ValueResult>): TriggerDeltaV4;
  /** 取出效果内插入意图造成的增量 */
  takeIntentDeltas(): TriggerDeltaV4[];
}

export interface TriggerTransactionInputV4 {
  state: GameState;
  chain: GameEvent[];
  intentDelta: TriggerDeltaV4;
  beforeState: GameState;
  human: boolean;
  executor: TriggerExecutorV4;
  triggers: readonly CompiledTrigger[];
  terrain: TerrainCatalog;
  transitionCursor: TransitionCursor;
  /** initState 的初始回合 pass：注入 TURN_START(1) */
  init?: boolean;
}

// ---------- 条件匹配 ----------

function makeEvalContext(
  input: TriggerTransactionInputV4,
  trigger: CompiledTrigger,
  delta: TriggerDeltaV4 | undefined,
  transition: TriggerEvalContext['transition'],
  fired: ReadonlySet<string>,
): TriggerEvalContext {
  return {
    state: input.state,
    beforeState: input.beforeState,
    delta,
    transition,
    fired,
    host: null as never,
    terrain: input.terrain,
    selfTile: trigger.selfTile,
    mode: 'consumer',
    cidTable: trigger.cidTable,
    triggerIds: input.triggers.map((entry) => entry.source.id),
    services: SERVICES,
    valueCache: new Map(),
    refStack: new Set(),
  };
}

/** 匹配成功后冻结所有 cid 值，供延时执行与 ref_value 使用。 */
function collectFrozen(
  trigger: CompiledTrigger,
  ctx: TriggerEvalContext,
): Map<string, ValueResult> {
  const frozen = new Map<string, ValueResult>();
  for (const [cid, node] of trigger.cidTable) {
    if (isMacroInstance(node)) continue;
    if (getComponent('value', node.op)) {
      frozen.set(cid, evaluateValueNode(node, ctx));
      continue;
    }
    if (getComponent('condition', node.op)) {
      const result = evaluateConditionNode(node, ctx);
      frozen.set(cid, { ok: true, value: result.list ? result.list.values : result.bool });
    }
  }
  return frozen;
}

function matchTrigger(
  trigger: CompiledTrigger,
  input: TriggerTransactionInputV4,
  delta: TriggerDeltaV4 | undefined,
  transition: TriggerEvalContext['transition'],
  fired: ReadonlySet<string>,
): Map<string, ValueResult> | null {
  const ctx = makeEvalContext(input, trigger, delta, transition, fired);
  if (!evaluateConditionNode(trigger.when, ctx).bool) return null;
  return collectFrozen(trigger, ctx);
}

// ---------- 分类与排序 ----------

const EVENT_OPS = new Set([
  'tile_owner_changed',
  'force_gone',
  'phase_start',
  'phase_end',
  'turn_start',
  'soldier_enter',
  'soldier_leave',
  'trigger_fired',
]);

const WORLD_OPS = new Set(['phase_start', 'phase_end', 'turn_start']);

function containsOp(root: ComponentNode, ops: ReadonlySet<string>, includeChanged: boolean): boolean {
  let found = false;
  walkComponent(root, '', (node) => {
    if (found) return;
    if (ops.has(node.op)) {
      found = true;
      return;
    }
    if (includeChanged && node.op === 'state_assert') {
      const cmp = node.params.cmp;
      if (cmp?.kind === 'literal' && cmp.value === 'changed') found = true;
    }
  });
  return found;
}

function hasEventCondition(trigger: CompiledTrigger): boolean {
  return containsOp(trigger.when, EVENT_OPS, true);
}

function hasWorldCondition(trigger: CompiledTrigger): boolean {
  return containsOp(trigger.when, WORLD_OPS, false);
}

function triggerOrder(triggers: readonly CompiledTrigger[]): Map<string, number> {
  const order = new Map<string, number>();
  triggers.forEach((trigger, index) => order.set(trigger.source.id, index));
  return order;
}

function compareTriggers(a: CompiledTrigger, b: CompiledTrigger, order: Map<string, number>): number {
  const tierA = a.terrain ? 0 : 1;
  const tierB = b.terrain ? 0 : 1;
  if (tierA !== tierB) return tierA - tierB;
  if (a.terrain && b.terrain) {
    if (a.terrain.slot !== b.terrain.slot) return a.terrain.slot - b.terrain.slot;
    if (a.terrain.tile !== b.terrain.tile) return a.terrain.tile - b.terrain.tile;
    if (a.priority !== b.priority) return b.priority - a.priority;
    return a.source.id < b.source.id ? -1 : a.source.id > b.source.id ? 1 : 0;
  }
  if (a.priority !== b.priority) return b.priority - a.priority;
  const indexA = order.get(a.source.id) ?? 0;
  const indexB = order.get(b.source.id) ?? 0;
  if (indexA !== indexB) return indexA - indexB;
  return a.source.id < b.source.id ? -1 : a.source.id > b.source.id ? 1 : 0;
}

function isEligible(
  trigger: CompiledTrigger,
  state: GameState,
  firedThisTx: ReadonlySet<string>,
): boolean {
  const runtime = state.triggerRuntime;
  if (!runtime) return false;
  const id = trigger.source.id;
  if (trigger.once && (runtime.firedCounts[id] ?? 0) > 0) return false;
  if (!trigger.repeatable && firedThisTx.has(id)) return false;
  return true;
}

// ---------- 延时排期 ----------

function scheduleDelay(
  trigger: CompiledTrigger,
  state: GameState,
  frozen: ReadonlyMap<string, ValueResult>,
): void {
  const runtime = state.triggerRuntime;
  if (!runtime || !trigger.delay) return;
  const id = trigger.source.id;
  if (trigger.once && (runtime.firedCounts[id] ?? 0) > 0) return;
  if (runtime.pending.some((pending) => pending.triggerId === id)) return;

  const pending: PendingTriggerV4 = { triggerId: id, serial: runtime.nextSerial++ };
  if (trigger.terrain) pending.terrain = { ...trigger.terrain };
  if (trigger.selfTile !== undefined) pending.selfTile = trigger.selfTile;
  if (trigger.delay.unit === 'intent') {
    pending.dueIntentSeq = runtime.intentSeq + trigger.delay.amount;
  } else if (trigger.delay.unit === 'turn') {
    pending.dueTurnSeq = runtime.turnSeq + trigger.delay.amount;
  } else {
    pending.dueRound = state.turn + trigger.delay.amount;
  }
  if (frozen.size > 0) {
    const record: Record<string, ValueResult> = {};
    for (const [cid, result] of frozen) record[cid] = result;
    pending.frozen = record;
  }
  runtime.pending.push(pending);
}

// ---------- 动作 pass ----------

function runActionPass(
  input: TriggerTransactionInputV4,
  firedThisTx: Set<string>,
  counter: { value: number },
  initialDeltas?: TriggerDeltaV4[],
): void {
  const { state, chain, executor } = input;
  const runtime = state.triggerRuntime;
  if (!runtime) return;

  const order = triggerOrder(input.triggers);
  const defs = input.triggers
    .filter(hasEventCondition)
    .sort((a, b) => compareTriggers(a, b, order));
  const queue: Array<{ trigger: CompiledTrigger; frozen: Map<string, ValueResult> }> = [];
  const queued = new Set<string>();
  const scheduled = new Set<string>();

  const enqueueMatching = (delta: TriggerDeltaV4): void => {
    for (const trigger of defs) {
      const id = trigger.source.id;
      if (queued.has(id)) continue;
      if (!isEligible(trigger, state, firedThisTx)) continue;
      const frozen = matchTrigger(trigger, input, delta, undefined, firedThisTx);
      if (!frozen) continue;
      if (trigger.delay) {
        if (scheduled.has(id)) continue;
        scheduleDelay(trigger, state, frozen);
        scheduled.add(id);
        continue;
      }
      queue.push({ trigger, frozen });
      queued.add(id);
    }
    queue.sort((a, b) => compareTriggers(a.trigger, b.trigger, order));
  };

  for (const delta of initialDeltas ?? [input.intentDelta]) enqueueMatching(delta);

  while (queue.length > 0) {
    if (counter.value >= MAX_TRIGGER_FIRINGS) {
      chain.push({ level: 5, kind: 'TRIGGER_OVERFLOW', transactionSeq: runtime.transactionSeq });
      break;
    }
    const work = queue.shift() as { trigger: CompiledTrigger; frozen: Map<string, ValueResult> };
    const id = work.trigger.source.id;
    queued.delete(id);
    if (!isEligible(work.trigger, state, firedThisTx)) continue;

    firedThisTx.add(id);
    runtime.firedCounts[id] = (runtime.firedCounts[id] ?? 0) + 1;
    counter.value += 1;
    chain.push({ level: 5, kind: 'TRIGGER_FIRE', triggerId: id });

    const delta = executor.execute(work.trigger, work.frozen);
    enqueueMatching(delta);
    if (state.finished) break;
  }
}

// ---------- 回合 pass ----------

interface WorldPassState {
  initialized: boolean;
  lastIndex: number;
  cursor: TransitionCursor;
  seen: Set<string>;
  scheduled: Set<string>;
}

interface WorldWork {
  trigger: CompiledTrigger;
  transition: WorldTransitionV4;
  frozen: Map<string, ValueResult>;
}

function runWorldPass(
  input: TriggerTransactionInputV4,
  world: WorldPassState,
  firedThisTx: Set<string>,
  counter: { value: number },
  actionDelta?: TriggerDeltaV4,
): void {
  const { state, chain, executor } = input;
  const runtime = state.triggerRuntime;
  if (!runtime) return;

  const order = triggerOrder(input.triggers);
  const defs = input.triggers
    .filter(hasWorldCondition)
    .sort((a, b) => compareTriggers(a, b, order));
  const queue: WorldWork[] = [];

  const sortQueue = (): void => {
    queue.sort((a, b) => {
      if (a.transition.eventIndex !== b.transition.eventIndex) {
        return a.transition.eventIndex - b.transition.eventIndex;
      }
      return compareTriggers(a.trigger, b.trigger, order);
    });
  };

  const workKey = (trigger: CompiledTrigger, transition: { eventIndex: number; kind: string; phase: string }): string =>
    `${trigger.source.id}:${transition.eventIndex}:${transition.kind}:${transition.phase}`;

  const enqueueTransitions = (transitions: WorldTransitionV4[]): void => {
    for (const transition of transitions) {
      if (!transition) continue;
      for (const trigger of defs) {
        const key = workKey(trigger, transition);
        if (world.seen.has(key)) continue;
        if (!isEligible(trigger, state, firedThisTx)) continue;
        const frozen = matchTrigger(trigger, input, actionDelta, transition, firedThisTx);
        if (!frozen) continue;
        if (trigger.delay) {
          if (world.scheduled.has(trigger.source.id)) continue;
          scheduleDelay(trigger, state, frozen);
          world.scheduled.add(trigger.source.id);
          continue;
        }
        queue.push({ trigger, transition, frozen });
        world.seen.add(key);
      }
    }
    sortQueue();
  };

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
    const work = queue.shift() as WorldWork;
    if (!isEligible(work.trigger, state, firedThisTx)) continue;

    const id = work.trigger.source.id;
    firedThisTx.add(id);
    runtime.firedCounts[id] = (runtime.firedCounts[id] ?? 0) + 1;
    counter.value += 1;
    chain.push({ level: 5, kind: 'TRIGGER_FIRE', triggerId: id });

    executor.execute(work.trigger, work.frozen);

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
    enqueueTransitions([work.transition]);
    if (state.finished) break;
  }
}

// ---------- 状态监听 pass ----------

function runStateWatchPass(
  input: TriggerTransactionInputV4,
  firedThisTx: Set<string>,
  counter: { value: number },
): void {
  const { state, chain, executor } = input;
  const runtime = state.triggerRuntime;
  if (!runtime) return;

  const order = triggerOrder(input.triggers);
  const defs = input.triggers
    .filter((trigger) => !hasEventCondition(trigger))
    .sort((a, b) => compareTriggers(a, b, order));
  if (defs.length === 0) return;

  runtime.stateWatch ??= {};
  const watch = runtime.stateWatch;
  const toFire: Array<{ trigger: CompiledTrigger; frozen: Map<string, ValueResult> }> = [];

  for (const trigger of defs) {
    const id = trigger.source.id;
    const previous = watch[id] ?? false;
    const frozen = matchTrigger(trigger, input, undefined, undefined, firedThisTx);
    const now = frozen !== null;
    watch[id] = now;
    if (!now || previous || !frozen) continue;
    if (!isEligible(trigger, state, firedThisTx)) continue;
    if (trigger.delay) {
      scheduleDelay(trigger, state, frozen);
      continue;
    }
    toFire.push({ trigger, frozen });
  }

  for (const work of toFire) {
    if (counter.value >= MAX_TRIGGER_FIRINGS) {
      chain.push({ level: 5, kind: 'TRIGGER_OVERFLOW', transactionSeq: runtime.transactionSeq });
      break;
    }
    if (state.finished) break;
    if (!isEligible(work.trigger, state, firedThisTx)) continue;

    const id = work.trigger.source.id;
    firedThisTx.add(id);
    runtime.firedCounts[id] = (runtime.firedCounts[id] ?? 0) + 1;
    counter.value += 1;
    chain.push({ level: 5, kind: 'TRIGGER_FIRE', triggerId: id });

    const delta = executor.execute(work.trigger, work.frozen);
    const intentDeltas = executor.takeIntentDeltas();
    if (intentDeltas.length > 0) {
      runActionPass({ ...input, intentDelta: delta }, firedThisTx, counter, intentDeltas);
    }
  }
}

// ---------- 延时到期 ----------

function isDue(pending: PendingTriggerV4, state: GameState): boolean {
  const runtime = state.triggerRuntime;
  if (!runtime) return false;
  if (pending.dueIntentSeq !== undefined && runtime.intentSeq >= pending.dueIntentSeq) return true;
  if (pending.dueTurnSeq !== undefined && runtime.turnSeq >= pending.dueTurnSeq) return true;
  if (pending.dueRound !== undefined && state.turn >= pending.dueRound) return true;
  return false;
}

function frozenOf(pending: PendingTriggerV4): Map<string, ValueResult> | undefined {
  if (!pending.frozen) return undefined;
  return new Map(Object.entries(pending.frozen));
}

function runDueDelays(
  input: TriggerTransactionInputV4,
  firedThisTx: Set<string>,
  counter: { value: number },
): boolean {
  const { state, chain, executor } = input;
  const runtime = state.triggerRuntime;
  if (!runtime) return false;

  const due = runtime.pending
    .filter((pending) => isDue(pending, state))
    .sort((a, b) => {
      const tierA = a.terrain ? 0 : 1;
      const tierB = b.terrain ? 0 : 1;
      if (tierA !== tierB) return tierA - tierB;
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

  const dueSerials = new Set(due.map((pending) => pending.serial));
  runtime.pending = runtime.pending.filter((pending) => !dueSerials.has(pending.serial));
  const byId = new Map(input.triggers.map((trigger) => [trigger.source.id, trigger]));

  let executed = false;
  for (const pending of due) {
    if (state.finished) break;
    if (counter.value >= MAX_TRIGGER_FIRINGS) {
      chain.push({ level: 5, kind: 'TRIGGER_OVERFLOW', transactionSeq: runtime.transactionSeq });
      break;
    }
    const trigger = byId.get(pending.triggerId);
    if (!trigger) continue;
    const id = trigger.source.id;
    if (trigger.once && (runtime.firedCounts[id] ?? 0) > 0) continue;

    firedThisTx.add(id);
    runtime.firedCounts[id] = (runtime.firedCounts[id] ?? 0) + 1;
    counter.value += 1;
    executed = true;
    chain.push({ level: 5, kind: 'TRIGGER_FIRE', triggerId: id });

    const delta = executor.execute(trigger, frozenOf(pending));
    const intentDeltas = executor.takeIntentDeltas();
    if (input.human) {
      runActionPass({ ...input, intentDelta: delta }, firedThisTx, counter);
    } else if (intentDeltas.length > 0) {
      runActionPass({ ...input, intentDelta: delta }, firedThisTx, counter, intentDeltas);
    }
  }
  return executed;
}

/** 每次 applyIntent（triggerMode 且意图成功）或 initState 调用一次。 */
export function runTriggerTransaction(input: TriggerTransactionInputV4): void {
  const runtime = input.state.triggerRuntime;
  if (!runtime) return;
  runtime.transactionSeq += 1;
  if (input.human) runtime.intentSeq += 1;

  const firedThisTx = new Set<string>();
  const counter = { value: 0 };

  if (input.human) runActionPass(input, firedThisTx, counter);
  if (input.state.finished) return;

  const world: WorldPassState = {
    initialized: false,
    lastIndex: 0,
    cursor: input.transitionCursor,
    seen: new Set(),
    scheduled: new Set(),
  };
  runWorldPass(input, world, firedThisTx, counter, input.human ? input.intentDelta : undefined);

  let guard = 0;
  while (!input.state.finished && guard < 32) {
    guard += 1;
    const executed = runDueDelays(input, firedThisTx, counter);
    if (!executed) break;
    runWorldPass(input, world, firedThisTx, counter);
  }

  if (!input.state.finished) runStateWatchPass(input, firedThisTx, counter);
}
