// 宏参数洞/插槽/值组件的实时派生：正式与游离、类型交集、使用次数。
import type { DisplaySegment, SlotDef, TypeId } from '@dl/shared';
import { getComponent, intersectTypes, stateArgTypeId } from '@dl/shared';
import { outputType } from '../../registry/cascade';
import { isMacroNode, isSlotRef, nodeDef, resolveValueNode } from '../../editor/model/nodes';
import type { EditorDoc, EditorNode, EditorParam, MacroMeta } from '../../editor/model/types';
import { isSlotEntry } from '../../editor/model/types';

const ARG_KEYS = new Set(['seat', 'tile', 'trigger', 'text', 'var']);

export interface HoleOccurrence {
  nodeUid: string;
  path: string;
  accepted: TypeId[];
  label: string;
}

export interface HoleInfo {
  name: string;
  /** 交集后的可接受类型；游离洞为空 */
  types: TypeId[];
  /** 展示/校验使用的代表类型 */
  type?: TypeId;
  /** type 是否来自显式 holeDefaults；false 表示当前只是按交集首项兜底 */
  defaulted?: boolean;
  occurrences: HoleOccurrence[];
  formal: boolean;
}

export interface SlotInfo {
  slot: SlotDef;
  annotation: string;
  usages: number;
  displayRefs: number;
  formal: boolean;
}

export interface ValueInfo {
  node: EditorNode;
  label: string;
  outputType?: TypeId;
  references: number;
  formal: boolean;
  isRoot: boolean;
}

export function bodyRoots(doc: EditorDoc, meta: MacroMeta): EditorNode[] {
  if (meta.family === 'condition') return doc.condition ? [doc.condition] : [];
  if (meta.family === 'effect') return doc.effects.filter((entry): entry is EditorNode => !isSlotEntry(entry));
  const root = doc.values[0];
  return root ? [root] : [];
}

function walkNode(
  doc: EditorDoc,
  node: EditorNode,
  visit: (node: EditorNode) => void,
  seen: Set<string>,
): void {
  if (seen.has(node.uid)) return;
  seen.add(node.uid);
  visit(node);
  for (const param of Object.values(node.params)) walkParam(doc, param, visit, seen);
  for (const slot of Object.values(node.slots ?? {})) {
    if (!slot || (!Array.isArray(slot) && 'kind' in slot)) continue;
    if (Array.isArray(slot)) slot.forEach((child) => walkNode(doc, child, visit, seen));
    else walkNode(doc, slot, visit, seen);
  }
}

function walkParam(
  doc: EditorDoc,
  param: EditorParam,
  visit: (node: EditorNode) => void,
  seen: Set<string>,
): void {
  if (param.kind === 'value') {
    walkNode(doc, resolveValueNode(doc, param.node), visit, seen);
  } else if (param.kind === 'patch' || param.kind === 'args') {
    for (const inner of Object.values(param.fields)) walkParam(doc, inner, visit, seen);
  }
}

/** 参数位上可接受的类型；宏节点/未知参数返回 null。 */
export function acceptedForPath(node: EditorNode, path: string): TypeId[] | null {
  if (isMacroNode(node)) return null;
  const def = getComponent(node.family, node.op);
  if (!def) return null;
  const [group, field] = path.includes('.') ? path.split('.') : [null, path];
  if (!group) {
    const param = def.params.find((entry) => entry.key === field);
    if (!param || param.type.kind !== 'static') return null;
    return param.type.accepted;
  }
  if (group === 'patch') {
    const param = def.params.find((entry) => entry.key === field);
    if (!param || param.type.kind !== 'static') return null;
    return param.type.accepted;
  }
  if (group === 'args' && ARG_KEYS.has(field)) {
    const type = stateArgTypeId(field);
    return type ? [type] : null;
  }
  return null;
}

function intersectAll(lists: TypeId[][]): TypeId[] {
  let current = lists[0] ?? [];
  for (const next of lists.slice(1)) {
    const merged: TypeId[] = [];
    for (const left of current) {
      for (const right of next) {
        const meet = intersectTypes(left, right);
        if (meet && !merged.includes(meet)) merged.push(meet);
      }
    }
    current = merged;
    if (current.length === 0) break;
  }
  return current;
}

/** hole 出现位置：只统计给定根节点可达的节点。 */
export function collectHoleOccurrencesForRoots(
  doc: EditorDoc,
  roots: readonly EditorNode[],
): Map<string, HoleOccurrence[]> {
  const map = new Map<string, HoleOccurrence[]>();
  const seen = new Set<string>();

  const add = (name: string, occurrence: HoleOccurrence): void => {
    const list = map.get(name) ?? [];
    list.push(occurrence);
    map.set(name, list);
  };

  const visit = (node: EditorNode): void => {
    if (isMacroNode(node)) return;
    for (const [key, value] of Object.entries(node.params)) {
      if (value.kind === 'hole') {
        const accepted = acceptedForPath(node, key);
        if (accepted) add(value.name, { nodeUid: node.uid, path: key, accepted, label: key });
      } else if (value.kind === 'patch' || value.kind === 'args') {
        for (const [field, inner] of Object.entries(value.fields)) {
          if (inner.kind !== 'hole') continue;
          const path = `${key}.${field}`;
          const accepted = acceptedForPath(node, path);
          if (accepted) add(inner.name, { nodeUid: node.uid, path, accepted, label: field });
        }
      }
    }
  };

  for (const root of roots) walkNode(doc, root, visit, seen);
  return map;
}

/** hole 出现位置：只统计正式宏体（condition/effects/value 根）可达的节点。 */
export function collectHoleOccurrences(doc: EditorDoc, meta: MacroMeta): Map<string, HoleOccurrence[]> {
  return collectHoleOccurrencesForRoots(doc, bodyRoots(doc, meta));
}

export interface HoleDefaults {
  orphanHoles?: readonly string[];
  holeDefaults?: Record<string, TypeId>;
}

/** 由显式根节点与洞默认值派生参数洞（触发器组合内部触发器可传入 condition + effects + values）。 */
export function deriveHolesForRoots(
  doc: EditorDoc,
  roots: readonly EditorNode[],
  ctx: HoleDefaults = {},
): HoleInfo[] {
  const occurrences = collectHoleOccurrencesForRoots(doc, roots);
  const names = new Set<string>([...occurrences.keys(), ...(ctx.orphanHoles ?? [])]);
  const out: HoleInfo[] = [];
  for (const name of names) {
    const list = occurrences.get(name) ?? [];
    const types = intersectAll(list.map((entry) => entry.accepted));
    const fallback = ctx.holeDefaults?.[name];
    const defaulted = Boolean(fallback && types.includes(fallback));
    out.push({ name, types, type: defaulted ? fallback : types[0], defaulted, occurrences: list, formal: list.length > 0 });
  }
  return out.sort((left, right) => {
    if (left.formal !== right.formal) return left.formal ? -1 : 1;
    return 0;
  });
}

export function deriveHoles(doc: EditorDoc, meta: MacroMeta): HoleInfo[] {
  return deriveHolesForRoots(doc, bodyRoots(doc, meta), meta);
}

export function collectSlotUsageForRoots(
  doc: EditorDoc,
  roots: readonly EditorNode[],
): Map<string, number> {
  const counts = new Map<string, number>();
  const bump = (name: string): void => {
    counts.set(name, (counts.get(name) ?? 0) + 1);
  };
  const seen = new Set<string>();

  const visit = (node: EditorNode): void => {
    for (const value of Object.values(node.params)) {
      if (value.kind === 'slotRef') bump(value.name);
      else if (value.kind === 'patch' || value.kind === 'args') {
        for (const inner of Object.values(value.fields)) {
          if (inner.kind === 'slotRef') bump(inner.name);
        }
      }
    }
    for (const value of Object.values(node.slots ?? {})) {
      if (!value) continue;
      if (Array.isArray(value)) value.forEach(visit);
      else if (isSlotRef(value)) bump(value.name);
      else visit(value);
    }
  };

  for (const root of roots) walkNode(doc, root, visit, seen);
  return counts;
}

export function collectSlotUsage(doc: EditorDoc, meta: MacroMeta): Map<string, number> {
  return collectSlotUsageForRoots(doc, bodyRoots(doc, meta));
}

function displayParamCounts(segments: readonly DisplaySegment[], counts = new Map<string, number>()): Map<string, number> {
  for (const segment of segments) {
    if (segment.kind === 'param') counts.set(segment.key, (counts.get(segment.key) ?? 0) + 1);
    else if (segment.kind === 'group') displayParamCounts(segment.segments, counts);
  }
  return counts;
}

export function displaySlotRefs(segments: readonly DisplaySegment[]): string[] {
  const out: string[] = [];
  const visit = (list: readonly DisplaySegment[]): void => {
    for (const segment of list) {
      if (segment.kind === 'slot') out.push(segment.name);
      else if (segment.kind === 'group') visit(segment.segments);
    }
  };
  visit(segments);
  return out;
}

export function deriveSlotInfos(
  slots: readonly SlotDef[],
  usage: ReadonlyMap<string, number>,
  displaySlotNames: readonly string[],
): SlotInfo[] {
  return slots.map((slot) => {
    const usages = usage.get(slot.name) ?? 0;
    return {
      slot,
      annotation: slot.label ?? slot.name,
      usages,
      displayRefs: displaySlotNames.filter((name) => name === slot.name).length,
      formal: usages > 0,
    };
  });
}

export function deriveSlots(doc: EditorDoc, meta: MacroMeta): SlotInfo[] {
  return deriveSlotInfos(
    meta.slots,
    collectSlotUsage(doc, meta),
    displaySlotRefs(meta.display.template),
  );
}

export function deriveValuesForRoots(
  doc: EditorDoc,
  roots: readonly EditorNode[],
  rootUid?: string,
): ValueInfo[] {
  const refs = countReferencesForRoots(doc, roots);
  return doc.values.map((node) => {
    const def = nodeDef(node);
    const references = refs.get(node.uid) ?? 0;
    return {
      node,
      label: nodeLabel(node),
      outputType: def ? outputTypeOf(node) : undefined,
      references,
      formal: references > 0 || node.uid === rootUid,
      isRoot: node.uid === rootUid,
    };
  });
}

export function deriveValues(doc: EditorDoc, meta: MacroMeta): ValueInfo[] {
  const rootUid = meta.family === 'value' ? doc.values[0]?.uid : undefined;
  return deriveValuesForRoots(doc, bodyRoots(doc, meta), rootUid);
}

function outputTypeOf(node: EditorNode): TypeId | undefined {
  const def = nodeDef(node);
  if (!def) return undefined;
  try {
    // 值组件的输出类型由其 provides 表达式决定；参数环境取默认值。
    return outputType(def, { types: {} });
  } catch {
    return undefined;
  }
}

function nodeLabel(node: EditorNode): string {
  const def = nodeDef(node);
  if (def) return def.display.label;
  if (isMacroNode(node)) return `${node.macroId}@${node.version}`;
  return '值组件';
}

export function countReferencesForRoots(
  doc: EditorDoc,
  roots: readonly EditorNode[],
): Map<string, number> {
  const counts = new Map<string, number>();
  const seen = new Set<string>();
  const bump = (uid: string): void => {
    counts.set(uid, (counts.get(uid) ?? 0) + 1);
  };
  const visit = (node: EditorNode): void => {
    if (seen.has(node.uid)) return;
    seen.add(node.uid);
    for (const param of Object.values(node.params)) {
      if (param.kind === 'value') {
        bump(param.node.uid);
        visit(resolveValueNode(doc, param.node));
      } else if (param.kind === 'patch' || param.kind === 'args') {
        for (const inner of Object.values(param.fields)) {
          if (inner.kind !== 'value') continue;
          bump(inner.node.uid);
          visit(resolveValueNode(doc, inner.node));
        }
      }
    }
    for (const slot of Object.values(node.slots ?? {})) {
      if (!slot) continue;
      if (Array.isArray(slot)) slot.forEach(visit);
      else if (!isSlotRef(slot)) visit(slot);
    }
  };
  for (const root of roots) visit(root);
  return counts;
}

/** 正式洞（进入宏体）的展示引用计数；游离洞不可用于展示文本。 */
export function holeDisplayCounts(_doc: EditorDoc, meta: MacroMeta): Map<string, number> {
  return displayParamCounts(meta.display.template);
}

/** 多个展示模板（触发器组合的 when + then）合并后的参数引用计数。 */
export function displayParamCountsForTemplates(
  templates: readonly (readonly DisplaySegment[])[],
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const template of templates) displayParamCounts(template, counts);
  return counts;
}

export function nextHoleName(holes: readonly HoleInfo[]): string {
  const used = new Set(holes.map((hole) => hole.name));
  let index = holes.length + 1;
  while (used.has(`参数${index}`)) index += 1;
  return `参数${index}`;
}

/** 洞改名时用于排除不兼容注释：空类型（游离）视为兼容。 */
export function compatibleHoleNames(holes: readonly HoleInfo[], accepted: readonly TypeId[] | null): string[] {
  if (!accepted || accepted.length === 0) return holes.map((hole) => hole.name);
  return holes
    .filter((hole) => {
      if (hole.types.length === 0) return true;
      return hole.types.some((left) => accepted.some((right) => intersectTypes(left, right) !== undefined));
    })
    .map((hole) => hole.name);
}

export function findHole(holes: readonly HoleInfo[], name: string): HoleInfo | undefined {
  return holes.find((hole) => hole.name === name);
}

/** 宏体内使用某个洞的参数位（用于检查器定位）。 */
export function firstHoleOccurrence(holes: readonly HoleInfo[], name: string): HoleOccurrence | undefined {
  return findHole(holes, name)?.occurrences[0];
}
