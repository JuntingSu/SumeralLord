// 宏展开（§8）：component 单根 / fragment 列表；hole 绑定、slotRef 替换、cid 重映射。
// 触发器级宏（kind: 'trigger'）在 ./expand-triggers.ts 中先展平，再由这里展开内部组件宏。
import type {
  ComponentNode,
  ComponentNodeObject,
  MacroBodyNode,
  MacroBodyNodeObject,
  MacroDef,
  MacroInstance,
  MacroParamValue,
  MacroSlotValue,
  ParamValue,
  TriggerDefV4,
} from '../model.js';
import { isComponentMacroDef, isTriggerMacroDef } from '../model.js';
import { isMacroInstance } from '../serialize.js';
import { macroKey } from '../validate/context.js';

/** 宏索引；触发器宏内嵌的组件宏依赖也一并登记，缺失时以地图条目为准。 */
export function macroIndex(macros: readonly MacroDef[]): Map<string, MacroDef> {
  const map = new Map<string, MacroDef>();
  const add = (macro: MacroDef): void => {
    const key = macroKey(macro.id, macro.version);
    if (map.has(key)) return;
    map.set(key, macro);
    if (isTriggerMacroDef(macro)) {
      for (const dep of macro.dependencies ?? []) add(dep);
    }
  };
  for (const macro of macros) add(macro);
  return map;
}

export interface MacroExpandContext {
  macros: ReadonlyMap<string, MacroDef>;
  nextCid: () => string;
  /** 展开中的宏实例（递归保护） */
  stack?: Set<object>;
  /**
   * 文本 / 变量 id 命名空间前缀（`<triggerId>/<ns>/`）。
   * 宏体内字面量 id 会被加上该前缀，hole / slot 传入的外部值不受影响。
   */
  textPrefix?: string;
}

function isSlotRef(value: MacroSlotValue | MacroBodyNode): value is { kind: 'slotRef'; name: string } {
  return !Array.isArray(value) && typeof value === 'object' && 'kind' in value && value.kind === 'slotRef';
}

export function isMacroBodyMacroNode(node: MacroBodyNode): node is Extract<MacroBodyNode, { kind: 'macro' }> {
  return 'kind' in node && node.kind === 'macro';
}

// ---------- 命名空间：宏体内字面量 text_id / var_id ----------

function prefixLiteral(node: MacroBodyNodeObject, key: string, prefix: string): void {
  const value = node.params[key];
  if (!value || value.kind !== 'literal') return;
  if (typeof value.value !== 'string') return;
  value.value = `${prefix}${value.value}`;
}

function prefixArgsField(node: MacroBodyNodeObject, field: 'text' | 'var', prefix: string): void {
  const args = node.params.args;
  if (!args || args.kind !== 'args') return;
  const value = args.fields[field];
  if (!value || value.kind !== 'literal') return;
  if (typeof value.value !== 'string') return;
  value.value = `${prefix}${value.value}`;
}

/** 克隆宏体并把字面量 text_id / var_id 加上实例命名空间前缀。 */
export function namespaceBodyIds(node: MacroBodyNode, prefix: string, seen: Set<MacroBodyNode>): MacroBodyNode {
  if (isMacroBodyMacroNode(node)) {
    if (seen.has(node)) return node;
    seen.add(node);
    const out: MacroBodyNode = {
      kind: 'macro',
      macroId: node.macroId,
      version: node.version,
      params: namespaceParamIds(node.params, prefix, seen),
    };
    if (node.cid) out.cid = node.cid;
    if (node.slots) out.slots = namespaceSlotIds(node.slots, prefix, seen);
    return out;
  }
  if (seen.has(node)) return node;
  seen.add(node);
  const out: MacroBodyNodeObject = {
    op: node.op,
    params: namespaceParamIds(node.params, prefix, seen),
  };
  if (node.cid) out.cid = node.cid;
  if (node.op === 'show_text' || node.op === 'show_choice_text' || node.op === 'hide_text') {
    prefixLiteral(out, 'text_id', prefix);
  }
  if (node.op === 'declare' || node.op === 'change' || node.op === 'variable_value') {
    prefixLiteral(out, 'var_id', prefix);
  }
  if (node.op === 'state_assert' || node.op === 'state_value') {
    prefixArgsField(out, 'text', prefix);
    prefixArgsField(out, 'var', prefix);
  }
  if (node.slots) out.slots = namespaceSlotIds(node.slots, prefix, seen);
  return out;
}

function namespaceParamIds(
  params: Record<string, MacroParamValue>,
  prefix: string,
  seen: Set<MacroBodyNode>,
): Record<string, MacroParamValue> {
  const out: Record<string, MacroParamValue> = {};
  for (const [key, value] of Object.entries(params)) out[key] = namespaceParamValue(value, prefix, seen);
  return out;
}

function namespaceParamValue(
  value: MacroParamValue,
  prefix: string,
  seen: Set<MacroBodyNode>,
): MacroParamValue {
  switch (value.kind) {
    case 'literal':
    case 'modifier':
    case 'hole':
    case 'slotRef':
      return { ...value };
    case 'value':
      return { kind: 'value', node: namespaceBodyIds(value.node, prefix, seen) };
    case 'patch':
    case 'args': {
      const fields: Record<string, MacroParamValue> = {};
      for (const [key, inner] of Object.entries(value.fields)) {
        fields[key] = namespaceParamValue(inner, prefix, seen);
      }
      return { kind: value.kind, fields };
    }
  }
}

function namespaceSlotIds(
  slots: Record<string, MacroSlotValue>,
  prefix: string,
  seen: Set<MacroBodyNode>,
): Record<string, MacroSlotValue> {
  const out: Record<string, MacroSlotValue> = {};
  for (const [key, value] of Object.entries(slots)) {
    if (Array.isArray(value)) out[key] = value.map((node) => namespaceBodyIds(node, prefix, seen));
    else if (isSlotRef(value)) out[key] = { kind: 'slotRef', name: value.name };
    else out[key] = namespaceBodyIds(value, prefix, seen);
  }
  return out;
}

// ---------- 缺失宏 ----------

function collectMissingParam(
  value: ParamValue,
  macros: ReadonlyMap<string, MacroDef>,
  missing: Set<string>,
): void {
  if (value.kind === 'value') {
    collectMissingNode(value.node, macros, missing);
  } else if (value.kind === 'patch' || value.kind === 'args') {
    for (const inner of Object.values(value.fields)) collectMissingParam(inner, macros, missing);
  }
}

function collectMissingNode(
  node: ComponentNode,
  macros: ReadonlyMap<string, MacroDef>,
  missing: Set<string>,
): void {
  if (isMacroInstance(node)) {
    const key = macroKey(node.macroId, node.version);
    if (!macros.has(key)) missing.add(key);
    for (const value of Object.values(node.params ?? {})) collectMissingParam(value, macros, missing);
    for (const value of Object.values(node.slots ?? {})) {
      if (Array.isArray(value)) value.forEach((child) => collectMissingNode(child, macros, missing));
      else if (value) collectMissingNode(value, macros, missing);
    }
    return;
  }
  for (const value of Object.values(node.params ?? {})) collectMissingParam(value, macros, missing);
  for (const value of Object.values(node.slots ?? {})) {
    if (Array.isArray(value)) value.forEach((child) => collectMissingNode(child, macros, missing));
    else if (value) collectMissingNode(value, macros, missing);
  }
}

/** 编译前检查：递归收集地图未内嵌的宏实例 key（id@version）。 */
export function findMissingMacros(
  trigger: TriggerDefV4,
  macros: ReadonlyMap<string, MacroDef>,
): string[] {
  const missing = new Set<string>();
  collectMissingNode(trigger.when, macros, missing);
  for (const effect of trigger.effects) collectMissingNode(effect, macros, missing);
  for (const entry of trigger.components ?? []) collectMissingNode(entry.node, macros, missing);
  return [...missing];
}

// ---------- 节点展开 ----------

function expandParam(value: ParamValue, ctx: MacroExpandContext): ParamValue {
  switch (value.kind) {
    case 'literal':
    case 'modifier':
      return value;
    case 'value': {
      const node = expandComponentNode(value.node, ctx);
      return node ? { kind: 'value', node } : value;
    }
    case 'patch':
    case 'args': {
      const fields: Record<string, ParamValue> = {};
      for (const [key, inner] of Object.entries(value.fields)) {
        fields[key] = expandParam(inner, ctx);
      }
      return { kind: value.kind, fields };
    }
  }
}

function expandChildren(
  value: ComponentNode | ComponentNode[],
  ctx: MacroExpandContext,
): ComponentNodeObject[] {
  const list = Array.isArray(value) ? value : [value];
  const out: ComponentNodeObject[] = [];
  for (const child of list) {
    if (isMacroInstance(child)) {
      const macro = ctx.macros.get(macroKey(child.macroId, child.version));
      if (macro && isComponentMacroDef(macro) && macro.kind === 'fragment') {
        out.push(...expandFragmentInstance(child, ctx));
        continue;
      }
    }
    const expanded = expandComponentNode(child, ctx);
    if (expanded) out.push(expanded);
  }
  return out;
}

function expandSlots(
  slots: ComponentNodeObject['slots'],
  ctx: MacroExpandContext,
): ComponentNodeObject['slots'] {
  if (!slots) return undefined;
  const out: Record<string, ComponentNode | ComponentNode[]> = {};
  for (const [key, value] of Object.entries(slots)) {
    if (value === undefined) continue;
    const children = expandChildren(value, ctx);
    if (Array.isArray(value)) {
      if (children.length > 0) out[key] = children;
    } else if (children[0]) {
      out[key] = children[0];
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function expandObject(node: ComponentNodeObject, ctx: MacroExpandContext): ComponentNodeObject {
  const params: Record<string, ParamValue> = {};
  for (const [key, value] of Object.entries(node.params)) {
    params[key] = expandParam(value, ctx);
  }
  const out: ComponentNodeObject = { op: node.op, params };
  if (node.cid) out.cid = node.cid;
  const slots = expandSlots(node.slots, ctx);
  if (slots) out.slots = slots;
  return out;
}

export function expandComponentNode(
  node: ComponentNode,
  ctx: MacroExpandContext,
): ComponentNodeObject | null {
  if (!isMacroInstance(node)) return expandObject(node, ctx);
  const macro = ctx.macros.get(macroKey(node.macroId, node.version));
  if (!macro || !isComponentMacroDef(macro) || macro.kind !== 'component') return null;
  const body = Array.isArray(macro.body) ? macro.body[0] : macro.body;
  if (!body) return null;
  const stack = ctx.stack ?? new Set<object>();
  if (stack.has(node)) return null;
  stack.add(node);
  try {
    const out = expandBody(body, node, { ...ctx, stack });
    return out && isMacroInstance(out) ? expandComponentNode(out, { ...ctx, stack }) : out;
  } finally {
    stack.delete(node);
  }
}

export function expandFragmentInstance(
  node: MacroInstance,
  ctx: MacroExpandContext,
): ComponentNodeObject[] {
  const macro = ctx.macros.get(macroKey(node.macroId, node.version));
  if (!macro || !isComponentMacroDef(macro) || macro.kind !== 'fragment') return [];
  const bodies = Array.isArray(macro.body) ? macro.body : [macro.body];
  const stack = ctx.stack ?? new Set<object>();
  if (stack.has(node)) return [];
  stack.add(node);
  try {
    const out: ComponentNodeObject[] = [];
    for (const body of bodies) {
      const expanded = expandBody(body, node, { ...ctx, stack });
      if (!expanded) continue;
      const resolved = isMacroInstance(expanded)
        ? expandComponentNode(expanded, { ...ctx, stack })
        : expanded;
      if (resolved) out.push(resolved);
    }
    return out;
  } finally {
    stack.delete(node);
  }
}

function collectBodyCids(
  body: MacroBodyNode,
  map: Map<string, string>,
  ctx: MacroExpandContext,
): void {
  if (body.cid && !map.has(body.cid)) map.set(body.cid, ctx.nextCid());
  for (const value of Object.values(body.params)) collectParamCids(value, map, ctx);
  for (const value of Object.values(body.slots ?? {})) collectSlotCids(value, map, ctx);
}

function collectParamCids(
  value: MacroParamValue,
  map: Map<string, string>,
  ctx: MacroExpandContext,
): void {
  if (value.kind === 'value') {
    collectBodyCids(value.node, map, ctx);
  } else if (value.kind === 'patch' || value.kind === 'args') {
    for (const inner of Object.values(value.fields)) collectParamCids(inner, map, ctx);
  }
}

function collectSlotCids(
  value: MacroSlotValue,
  map: Map<string, string>,
  ctx: MacroExpandContext,
): void {
  if (Array.isArray(value)) {
    value.forEach((body) => collectBodyCids(body, map, ctx));
    return;
  }
  if (isSlotRef(value)) return;
  collectBodyCids(value, map, ctx);
}

function bodyParam(
  value: MacroParamValue,
  instance: MacroInstance,
  cidMap: Map<string, string>,
  ctx: MacroExpandContext,
): ParamValue | null {
  switch (value.kind) {
    case 'literal':
      return value.type
        ? { kind: 'literal', type: value.type, value: value.value }
        : { kind: 'literal', value: value.value };
    case 'modifier':
      return { kind: 'modifier', modifier: value.modifier };
    case 'value': {
      const node = bodyNode(value.node, instance, cidMap, ctx);
      return node ? { kind: 'value', node } : null;
    }
    case 'hole':
      return instance.params[value.name] ?? null;
    case 'slotRef': {
      const slot = instance.slots?.[value.name];
      if (!slot) return null;
      const node = Array.isArray(slot) ? slot[0] : slot;
      return node ? { kind: 'value', node } : null;
    }
    case 'patch':
    case 'args': {
      const fields: Record<string, ParamValue> = {};
      for (const [key, inner] of Object.entries(value.fields)) {
        const expanded = bodyParam(inner, instance, cidMap, ctx);
        if (expanded) fields[key] = expanded;
      }
      return { kind: value.kind, fields };
    }
  }
}

function bodySlotChildren(
  value: MacroSlotValue,
  instance: MacroInstance,
  cidMap: Map<string, string>,
  ctx: MacroExpandContext,
): ComponentNode[] {
  if (Array.isArray(value)) {
    return value
      .map((body) => bodyNode(body, instance, cidMap, ctx))
      .filter((body): body is ComponentNode => body !== null);
  }
  if (isSlotRef(value)) {
    const provided = instance.slots?.[value.name];
    if (provided === undefined) return [];
    return Array.isArray(provided) ? [...provided] : [provided];
  }
  const node = bodyNode(value, instance, cidMap, ctx);
  return node ? [node] : [];
}

function bodySlots(
  slots: MacroBodyNode['slots'],
  instance: MacroInstance,
  cidMap: Map<string, string>,
  ctx: MacroExpandContext,
): ComponentNodeObject['slots'] {
  if (!slots) return undefined;
  const out: Record<string, ComponentNode | ComponentNode[]> = {};
  for (const [key, value] of Object.entries(slots)) {
    if (Array.isArray(value)) {
      const children = bodySlotChildren(value, instance, cidMap, ctx);
      if (children.length > 0) out[key] = children;
      continue;
    }
    if (isSlotRef(value)) {
      const provided = instance.slots?.[value.name];
      if (provided !== undefined) out[key] = provided;
      continue;
    }
    const node = bodyNode(value, instance, cidMap, ctx);
    if (node) out[key] = node;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function bodyNode(
  body: MacroBodyNode,
  instance: MacroInstance,
  cidMap: Map<string, string>,
  ctx: MacroExpandContext,
): ComponentNode | null {
  if (isMacroBodyMacroNode(body)) return nestedMacroNode(body, instance, cidMap, ctx);

  const params: Record<string, ParamValue> = {};
  for (const [key, value] of Object.entries(body.params)) {
    const expanded = bodyParam(value, instance, cidMap, ctx);
    if (expanded) params[key] = expanded;
  }
  const node: ComponentNodeObject = { op: body.op, params };
  if (body.cid) {
    const cid = cidMap.get(body.cid);
    if (cid) node.cid = cid;
  }
  const slots = bodySlots(body.slots, instance, cidMap, ctx);
  if (slots) node.slots = slots;

  // 宏内部 cid 引用重映射
  if (node.op === 'ref_value') {
    const ref = node.params.cid;
    if (ref?.kind === 'literal' && typeof ref.value === 'string' && cidMap.has(ref.value)) {
      ref.value = cidMap.get(ref.value) as string;
    }
  }
  return node;
}

/** 宏体里嵌套的组件宏实例：先替换 hole / slotRef，再产出普通 MacroInstance。 */
function nestedMacroNode(
  body: Extract<MacroBodyNode, { kind: 'macro' }>,
  instance: MacroInstance,
  cidMap: Map<string, string>,
  ctx: MacroExpandContext,
): MacroInstance {
  const params: Record<string, ParamValue> = {};
  for (const [key, value] of Object.entries(body.params)) {
    const expanded = bodyParam(value, instance, cidMap, ctx);
    if (expanded) params[key] = expanded;
  }
  const node: MacroInstance = { kind: 'macro', macroId: body.macroId, version: body.version, params };
  if (body.slots) {
    const slots: Record<string, ComponentNode | ComponentNode[]> = {};
    for (const [key, value] of Object.entries(body.slots)) {
      if (Array.isArray(value)) {
        const children = bodySlotChildren(value, instance, cidMap, ctx);
        if (children.length > 0) slots[key] = children;
      } else if (isSlotRef(value)) {
        const provided = instance.slots?.[value.name];
        if (provided !== undefined) slots[key] = provided;
      } else {
        const child = bodyNode(value, instance, cidMap, ctx);
        if (child) slots[key] = child;
      }
    }
    if (Object.keys(slots).length > 0) node.slots = slots;
  }
  return node;
}

export function expandBody(
  body: MacroBodyNode,
  instance: MacroInstance,
  ctx: MacroExpandContext,
): ComponentNode | null {
  // 实例命名空间：每个宏实例一份，避免同宏多次展开时 text_id / var_id 相撞。
  const textPrefix = ctx.textPrefix === undefined ? undefined : `${ctx.textPrefix}${ctx.nextCid()}/`;
  const source = textPrefix ? namespaceBodyIds(body, textPrefix, new Set()) : body;
  const cidMap = new Map<string, string>();
  collectBodyCids(source, cidMap, ctx);
  return bodyNode(source, instance, cidMap, ctx);
}

/** 展开后的 TriggerDef：宏 instance → 普通组件树；缺失宏时保留原节点。 */
export function expandTriggerDef(
  trigger: TriggerDefV4,
  macros: ReadonlyMap<string, MacroDef>,
  nextCid: () => string,
  textPrefix?: string,
): TriggerDefV4 {
  const ctx: MacroExpandContext = { macros, nextCid, textPrefix: textPrefix ?? `${trigger.id}/` };
  const when = expandComponentNode(trigger.when, ctx) ?? trigger.when;
  const effects: ComponentNode[] = [];
  for (const effect of trigger.effects) {
    if (isMacroInstance(effect)) {
      const macro = ctx.macros.get(macroKey(effect.macroId, effect.version));
      if (macro && isComponentMacroDef(macro) && macro.kind === 'fragment') {
        effects.push(...expandFragmentInstance(effect, ctx));
        continue;
      }
    }
    effects.push(expandComponentNode(effect, ctx) ?? effect);
  }
  const components = (trigger.components ?? []).map((entry) => ({
    cid: entry.cid,
    node: expandComponentNode(entry.node, ctx) ?? entry.node,
  }));
  return {
    ...trigger,
    when,
    effects,
    ...(components.length > 0 ? { components } : {}),
  };
}

/** 供触发器级展开器使用：已命名空间化的宏体节点 → 普通组件节点。 */
export function materializeBodyNode(
  body: MacroBodyNode,
  instance: MacroInstance,
  cidMap: Map<string, string>,
  nextCid: () => string,
): ComponentNode | null {
  const ctx: MacroExpandContext = { macros: new Map(), nextCid };
  collectBodyCids(body, cidMap, ctx);
  return bodyNode(body, instance, cidMap, ctx);
}

