// 触发器级宏展开：TriggerEntryV4[] → TriggerDefV4[]。
//
// 不变量：
// - 顺序：实例在原地展开为 macro.triggers 的声明顺序；内部 priority 原样保留。
// - id：`<实例id>/<局部id>`；实例 id 因此不得含 '/'。
// - 文本 / 变量：宏体内字面量 text_id / var_id 加 `<实例id>/` 前缀；
//   通过 hole / slot 传入的外部值不加前缀。
// - cid：每个内部触发器独立重映射（cid 是 trigger 作用域）。
// - trigger_fired：宏体内指向局部 id 的引用改写成展开后的完整 id。
// - 缺失宏 / hole / slot 时产出 issue 并跳过该内部触发器（初始化期由调用方抛错）。
import type {
  ComponentNode,
  ComponentNodeObject,
  MacroBodyNode,
  MacroDef,
  MacroInstance,
  MacroSlotRef,
  SlotDef,
  TriggerDefV4,
  TriggerEntryV4,
  TriggerMacroBody,
  TriggerMacroDef,
  TriggerMacroInstance,
  ValidationIssue,
} from '../model.js';
import { isTriggerMacroDef, isTriggerMacroInstance } from '../model.js';
import { isMacroInstance } from '../serialize.js';
import { macroIndex, materializeBodyNode, namespaceBodyIds } from './expand.js';
import { macroKey } from '../validate/context.js';

export interface TriggerMacroExpandResult {
  triggers: TriggerDefV4[];
  issues: ValidationIssue[];
}

function fail(code: string, message: string, path?: string): ValidationIssue {
  return { code, message, path, severity: 'error', source: 'instance' };
}

function isSlotRefEntry(entry: unknown): entry is MacroSlotRef {
  return (
    typeof entry === 'object' &&
    entry !== null &&
    !Array.isArray(entry) &&
    'kind' in entry &&
    (entry as { kind?: unknown }).kind === 'slotRef'
  );
}

/** 展开时的控制参数；默认值即可满足运行期与校验期两种场景。 */
export interface ExpandTriggerOptions {
  /** 自定义 cid 分配器（每个内部触发器一个） */
  cidAllocator?: (triggerId: string) => () => string;
}

function defaultAllocator(used: Set<string>): () => string {
  let seq = 1;
  return () => {
    let cid = '';
    do {
      cid = `m${seq++}`;
    } while (used.has(cid));
    used.add(cid);
    return cid;
  };
}

/** 宏体内指向局部触发器 id 的引用 → 展开后的完整 id。 */
function remapLocalTriggerRefs(
  node: ComponentNode | ComponentNodeObject,
  instanceId: string,
  localIds: ReadonlySet<string>,
): void {
  if (isMacroInstance(node)) {
    for (const value of Object.values(node.params ?? {})) {
      if (value.kind === 'value') remapLocalTriggerRefs(value.node, instanceId, localIds);
    }
    for (const value of Object.values(node.slots ?? {})) {
      if (Array.isArray(value)) value.forEach((child) => remapLocalTriggerRefs(child, instanceId, localIds));
      else if (value) remapLocalTriggerRefs(value, instanceId, localIds);
    }
    return;
  }
  const rewriteParam = (container: Record<string, { kind: string; value?: unknown }> | undefined, key: string): void => {
    const value = container?.[key];
    if (!value || value.kind !== 'literal') return;
    if (typeof value.value !== 'string') return;
    if (localIds.has(value.value)) value.value = `${instanceId}/${value.value}`;
  };
  if (node.op === 'trigger_fired') rewriteParam(node.params as never, 'trigger_id');
  if (node.op === 'state_assert' || node.op === 'state_value') {
    const args = node.params.args;
    if (args && args.kind === 'args') rewriteParam(args.fields as never, 'trigger');
  }
  for (const value of Object.values(node.params)) {
    if (value.kind === 'value') remapLocalTriggerRefs(value.node, instanceId, localIds);
    else if (value.kind === 'patch' || value.kind === 'args') {
      for (const inner of Object.values(value.fields)) {
        if (inner.kind === 'value') remapLocalTriggerRefs(inner.node, instanceId, localIds);
      }
    }
  }
  for (const value of Object.values(node.slots ?? {})) {
    if (!value) continue;
    if (Array.isArray(value)) value.forEach((child) => remapLocalTriggerRefs(child, instanceId, localIds));
    else remapLocalTriggerRefs(value, instanceId, localIds);
  }
}

function slotChildren(value: ComponentNode | ComponentNode[]): ComponentNode[] {
  return Array.isArray(value) ? value : [value];
}

function wrapConditionList(children: ComponentNodeObject[]): ComponentNodeObject {
  if (children.length === 1) return children[0];
  return { op: 'and', params: {}, slots: { items: children } };
}

interface MaterializeContext {
  instance: TriggerMacroInstance;
  macro: TriggerMacroDef;
  localIds: Set<string>;
  slotByName: Map<string, SlotDef>;
  issues: ValidationIssue[];
}

function resolveConditionSlot(
  ref: MacroSlotRef,
  ctx: MaterializeContext,
  path: string,
): ComponentNodeObject | null {
  const slot = ctx.slotByName.get(ref.name);
  if (!slot) {
    ctx.issues.push(fail('trigger.macro.slot_unknown', `${path}: 组合宏没有 slot ${ref.name}`, path));
    return null;
  }
  const provided = ctx.instance.slots?.[ref.name];
  if (provided === undefined) {
    if (slot.optional) return { op: 'and', params: {}, slots: { items: [] } };
    ctx.issues.push(fail('trigger.macro.slot_missing', `${path}: 组合宏 slot ${ref.name} 未填`, path));
    return null;
  }
  const children = slotChildren(provided).filter(
    (node): node is ComponentNodeObject => !isMacroInstance(node),
  );
  if (children.length === 0) {
    ctx.issues.push(fail('trigger.macro.slot_missing', `${path}: 组合宏 slot ${ref.name} 为空`, path));
    return null;
  }
  return wrapConditionList(children);
}

function resolveEffectSlot(
  ref: MacroSlotRef,
  ctx: MaterializeContext,
  path: string,
): ComponentNodeObject[] | null {
  const slot = ctx.slotByName.get(ref.name);
  if (!slot) {
    ctx.issues.push(fail('trigger.macro.slot_unknown', `${path}: 组合宏没有 slot ${ref.name}`, path));
    return null;
  }
  const provided = ctx.instance.slots?.[ref.name];
  if (provided === undefined) {
    if (slot.optional) return [];
    ctx.issues.push(fail('trigger.macro.slot_missing', `${path}: 组合宏 slot ${ref.name} 未填`, path));
    return null;
  }
  return slotChildren(provided).filter((node): node is ComponentNodeObject => !isMacroInstance(node));
}

function materializeTrigger(
  instance: TriggerMacroInstance,
  macro: TriggerMacroDef,
  body: TriggerMacroBody,
  options: ExpandTriggerOptions,
): { trigger: TriggerDefV4 | null; issues: ValidationIssue[] } {
  const path = `triggers.${instance.id}.${body.id}`;
  const issues: ValidationIssue[] = [];
  const localIds = new Set(macro.triggers.map((entry) => entry.id));
  const ctx: MaterializeContext = {
    instance,
    macro,
    localIds,
    slotByName: new Map(macro.slots.map((slot) => [slot.name, slot])),
    issues,
  };
  const expandedId = `${instance.id}/${body.id}`;
  const prefix = `${instance.id}/`;
  const pseudo: MacroInstance = {
    kind: 'macro',
    macroId: instance.macroId,
    version: instance.version,
    params: instance.params,
    ...(instance.slots ? { slots: instance.slots } : {}),
  };
  const usedCids = new Set<string>();
  const nextCid = options.cidAllocator ? options.cidAllocator(expandedId) : defaultAllocator(usedCids);
  const cidMap = new Map<string, string>();

  const materialize = (entry: MacroBodyNode): ComponentNode | null => {
    // 先给宏体字面量 id 加实例命名空间，再替换 hole / slot。
    const namespaced = namespaceBodyIds(entry, prefix, new Set());
    return materializeBodyNode(namespaced, pseudo, cidMap, nextCid);
  };

  let when: ComponentNode | null;
  if (isSlotRefEntry(body.when)) {
    when = resolveConditionSlot(body.when, ctx, `${path}.when`);
  } else {
    when = materialize(body.when);
  }

  const effects: ComponentNode[] = [];
  body.effects.forEach((entry, index) => {
    if (isSlotRefEntry(entry)) {
      const resolved = resolveEffectSlot(entry, ctx, `${path}.effects.${index}`);
      if (resolved) effects.push(...resolved);
      return;
    }
    const node = materialize(entry);
    if (node) effects.push(node);
  });

  if (!when) return { trigger: null, issues };

  const components: Array<{ cid: string; node: ComponentNode }> = [];
  for (const entry of body.components ?? []) {
    const node = materialize(entry.node);
    if (!node) continue;
    const cid = cidMap.get(entry.cid) ?? entry.cid;
    if (!isMacroInstance(node)) node.cid = cid;
    components.push({ cid, node });
  }

  // 局部触发器引用重映射（trigger_fired / state path args.trigger）
  remapLocalTriggerRefs(when, instance.id, localIds);
  effects.forEach((effect) => remapLocalTriggerRefs(effect, instance.id, localIds));
  components.forEach((entry) => remapLocalTriggerRefs(entry.node, instance.id, localIds));

  const trigger: TriggerDefV4 = {
    id: expandedId,
    when,
    effects,
  };
  if (body.priority !== undefined) trigger.priority = body.priority;
  if (body.once !== undefined) trigger.once = body.once;
  if (body.repeatable !== undefined) trigger.repeatable = body.repeatable;
  if (body.delay) trigger.delay = { ...body.delay };
  if (components.length > 0) trigger.components = components;
  return { trigger, issues };
}

/**
 * 把地图条目列表展平成纯 TriggerDefV4 列表。
 * 普通触发器原样保留（不深拷贝：调用方负责不可变性）。
 */
export function expandTriggerEntries(
  entries: readonly TriggerEntryV4[],
  macros: ReadonlyMap<string, MacroDef> | Iterable<MacroDef>,
  options: ExpandTriggerOptions = {},
): TriggerMacroExpandResult {
  const index =
    macros && typeof (macros as ReadonlyMap<string, MacroDef>).get === 'function'
      ? (macros as ReadonlyMap<string, MacroDef>)
      : macroIndex([...(macros as Iterable<MacroDef>)]);
  const triggers: TriggerDefV4[] = [];
  const issues: ValidationIssue[] = [];
  for (const entry of entries) {
    if (!isTriggerMacroInstance(entry)) {
      triggers.push(entry);
      continue;
    }
    const macro = index.get(macroKey(entry.macroId, entry.version));
    if (!macro || !isTriggerMacroDef(macro)) {
      issues.push(
        fail(
          'trigger.macro.missing',
          `缺少组合宏 ${entry.macroId}@${entry.version}（请在地图编辑器里重新导入）`,
          entry.id,
        ),
      );
      continue;
    }
    if (!entry.id || entry.id.includes('/')) {
      issues.push(fail('trigger.macro.id', `组合实例 id 必须非空且不含 '/'（${entry.id}）`, entry.id));
      continue;
    }
    for (const body of macro.triggers) {
      const result = materializeTrigger(entry, macro, body, options);
      issues.push(...result.issues);
      if (result.trigger) triggers.push(result.trigger);
    }
  }
  return { triggers, issues };
}

