// 宏展开（§8）：component 单根 / fragment 列表；hole 绑定、slotRef 替换、cid 重映射。
import type {
  ComponentNode,
  ComponentNodeObject,
  MacroBodyNode,
  MacroDef,
  MacroInstance,
  MacroParamValue,
  MacroSlotValue,
  ParamValue,
  TriggerDefV4,
} from '../model.js';
import { isMacroInstance } from '../serialize.js';
import { macroKey } from '../validate/context.js';

export function macroIndex(macros: readonly MacroDef[]): Map<string, MacroDef> {
  const map = new Map<string, MacroDef>();
  for (const macro of macros) map.set(macroKey(macro.id, macro.version), macro);
  return map;
}

export interface MacroExpandContext {
  macros: ReadonlyMap<string, MacroDef>;
  nextCid: () => string;
}

function isSlotRef(value: MacroSlotValue): value is { kind: 'slotRef'; name: string } {
  return !Array.isArray(value) && typeof value === 'object' && 'kind' in value && value.kind === 'slotRef';
}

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
      if (macro?.kind === 'fragment') {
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
  if (node.listFromArg) out.listFromArg = node.listFromArg;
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
  if (!macro || macro.kind !== 'component') return null;
  const body = Array.isArray(macro.body) ? macro.body[0] : macro.body;
  if (!body) return null;
  return expandBody(body, macro, node, ctx);
}

export function expandFragmentInstance(
  node: MacroInstance,
  ctx: MacroExpandContext,
): ComponentNodeObject[] {
  const macro = ctx.macros.get(macroKey(node.macroId, node.version));
  if (!macro || macro.kind !== 'fragment') return [];
  const bodies = Array.isArray(macro.body) ? macro.body : [macro.body];
  return bodies
    .map((body) => expandBody(body, macro, node, ctx))
    .filter((body): body is ComponentNodeObject => body !== null);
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
  macro: MacroDef,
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
      const node = bodyNode(value.node, macro, instance, cidMap, ctx);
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
        const expanded = bodyParam(inner, macro, instance, cidMap, ctx);
        if (expanded) fields[key] = expanded;
      }
      return { kind: value.kind, fields };
    }
  }
}

function bodySlots(
  slots: MacroBodyNode['slots'],
  macro: MacroDef,
  instance: MacroInstance,
  cidMap: Map<string, string>,
  ctx: MacroExpandContext,
): ComponentNodeObject['slots'] {
  if (!slots) return undefined;
  const out: Record<string, ComponentNode | ComponentNode[]> = {};
  for (const [key, value] of Object.entries(slots)) {
    if (Array.isArray(value)) {
      const children = value
        .map((body) => bodyNode(body, macro, instance, cidMap, ctx))
        .filter((body): body is ComponentNodeObject => body !== null);
      if (children.length > 0) out[key] = children;
      continue;
    }
    if (isSlotRef(value)) {
      const provided = instance.slots?.[value.name];
      if (provided !== undefined) out[key] = provided;
      continue;
    }
    const node = bodyNode(value, macro, instance, cidMap, ctx);
    if (node) out[key] = node;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function bodyNode(
  body: MacroBodyNode,
  macro: MacroDef,
  instance: MacroInstance,
  cidMap: Map<string, string>,
  ctx: MacroExpandContext,
): ComponentNodeObject | null {
  const params: Record<string, ParamValue> = {};
  for (const [key, value] of Object.entries(body.params)) {
    const expanded = bodyParam(value, macro, instance, cidMap, ctx);
    if (expanded) params[key] = expanded;
  }
  const node: ComponentNodeObject = { op: body.op, params };
  if (body.cid) {
    const cid = cidMap.get(body.cid);
    if (cid) node.cid = cid;
  }
  if (body.listFromArg) node.listFromArg = body.listFromArg;
  const slots = bodySlots(body.slots, macro, instance, cidMap, ctx);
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

function expandBody(
  body: MacroBodyNode,
  macro: MacroDef,
  instance: MacroInstance,
  ctx: MacroExpandContext,
): ComponentNodeObject | null {
  const cidMap = new Map<string, string>();
  collectBodyCids(body, cidMap, ctx);
  return bodyNode(body, macro, instance, cidMap, ctx);
}

/** 展开后的 TriggerDef：宏 instance → 普通组件树；缺失宏时保留原节点。 */
export function expandTriggerDef(
  trigger: TriggerDefV4,
  macros: ReadonlyMap<string, MacroDef>,
  nextCid: () => string,
): TriggerDefV4 {
  const ctx: MacroExpandContext = { macros, nextCid };
  const when = expandComponentNode(trigger.when, ctx) ?? trigger.when;
  const effects: ComponentNode[] = [];
  for (const effect of trigger.effects) {
    if (isMacroInstance(effect)) {
      const macro = ctx.macros.get(macroKey(effect.macroId, effect.version));
      if (macro?.kind === 'fragment') {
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
