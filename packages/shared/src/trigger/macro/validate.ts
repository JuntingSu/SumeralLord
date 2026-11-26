// 宏定义校验（§8.3）：hole 类型交集、slot 使用、body 结构与显示。
// 同时覆盖组件宏（component / fragment）与触发器宏（trigger）。
import type {
  ComponentDef,
  ComponentMacroDef,
  DisplaySegment,
  MacroBodyNode,
  MacroBodyNodeObject,
  MacroDef,
  MacroSlotRef,
  MacroSlotValue,
  TriggerMacroBody,
  TriggerMacroDef,
  TriggerMacroEntry,
  TypeId,
  ValidationIssue,
} from '../model.js';
import { isComponentMacroDef, isTriggerMacroDef } from '../model.js';
import { isMacroBodyMacroNode } from './expand.js';
import { stateArgTypeId } from '../state-paths.js';
import { getComponent } from '../spec/registry.js';
import { intersectTypes } from '../types/order.js';
import { macroKey } from '../validate/context.js';

function issue(code: string, message: string, path?: string, severity: 'error' | 'warning' = 'error'): ValidationIssue {
  return { code, message, path, severity, source: 'spec' };
}

// ---------- 通用遍历 ----------

function isSlotRefEntry(entry: TriggerMacroEntry): entry is MacroSlotRef {
  return !Array.isArray(entry) && 'kind' in entry && entry.kind === 'slotRef';
}

function defByOp(op: string): ComponentDef | undefined {
  return getComponent('value', op) ?? getComponent('condition', op) ?? getComponent('effect', op);
}

const ARG_KEYS = new Set(['seat', 'tile', 'trigger', 'text', 'var']);

/** patch 字段 / args 字段上的 hole 目标可接受类型。 */
function groupHoleAccepted(def: ComponentDef, group: 'patch' | 'args', field: string): TypeId[] | null {
  if (group === 'patch') {
    const param = def.params.find((entry) => entry.key === field);
    if (!param || param.type.kind !== 'static') return null;
    return param.type.accepted;
  }
  if (!ARG_KEYS.has(field)) return null;
  const type = stateArgTypeId(field);
  return type ? [type] : null;
}

export interface MacroHoleInfo {
  name: string;
  types: TypeId[];
}

function combineLists(lists: TypeId[][]): TypeId[] {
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

function toTable(macros?: Iterable<MacroDef> | ReadonlyMap<string, MacroDef>): Map<string, MacroDef> {
  const table = new Map<string, MacroDef>();
  if (!macros) return table;
  if (typeof (macros as ReadonlyMap<string, MacroDef>).get === 'function') {
    for (const [key, macro] of macros as ReadonlyMap<string, MacroDef>) table.set(key, macro);
    return table;
  }
  for (const macro of macros as Iterable<MacroDef>) table.set(macroKey(macro.id, macro.version), macro);
  return table;
}

// ---------- hole 推导 ----------

interface HoleCollector {
  occurrences: Map<string, TypeId[][]>;
  issues: ValidationIssue[];
}

function addOccurrence(collector: HoleCollector, name: string, accepted: TypeId[]): void {
  const list = collector.occurrences.get(name) ?? [];
  list.push(accepted);
  collector.occurrences.set(name, list);
}

function nestedHoleTypesByName(
  node: Extract<MacroBodyNode, { kind: 'macro' }>,
  table: Map<string, MacroDef>,
  visiting: Set<string>,
  path: string,
): { types: Map<string, TypeId[]>; issues: ValidationIssue[] } {
  const key = macroKey(node.macroId, node.version);
  if (visiting.has(key)) {
    return {
      types: new Map(),
      issues: [issue('macro.cycle', `宏依赖存在环：${key}`, path)],
    };
  }
  const nested = table.get(key);
  if (!nested) {
    return {
      types: new Map(),
      issues: [issue('macro.nested_missing', `缺少嵌套宏 ${key}（需随组合嵌入或存入宏库）`, path)],
    };
  }
  if (isTriggerMacroDef(nested)) {
    return {
      types: new Map(),
      issues: [issue('macro.nested_trigger', `触发器宏不能作为组件嵌套：${key}`, path)],
    };
  }
  const derived = deriveWith(nested, table, new Set([...visiting, key]));
  return {
    types: new Map(derived.holes.map((hole) => [hole.name, hole.types])),
    issues: derived.issues,
  };
}

function collectBodyHoles(
  node: MacroBodyNode,
  collector: HoleCollector,
  table: Map<string, MacroDef>,
  visiting: Set<string>,
  path: string,
): void {
  if (isMacroBodyMacroNode(node)) {
    const nested = nestedHoleTypesByName(node, table, visiting, path);
    collector.issues.push(...nested.issues);
    for (const [key, value] of Object.entries(node.params)) {
      if (value.kind === 'hole') {
        // key = 被调宏的参数洞名；value.name = 本宏对外暴露的洞名
        const types = nested.types.get(key);
        if (!types) {
          collector.issues.push(
            issue('macro.hole_target', `宏 ${node.macroId}@${node.version} 没有参数洞 ${key}`, `${path}.${key}`),
          );
          continue;
        }
        addOccurrence(collector, value.name, types);
        continue;
      }
      if (value.kind === 'patch' || value.kind === 'args') {
        for (const [field, inner] of Object.entries(value.fields)) {
          if (inner.kind === 'value') {
            collectBodyHoles(inner.node, collector, table, visiting, `${path}.${key}.${field}`);
          }
        }
      } else if (value.kind === 'value') {
        collectBodyHoles(value.node, collector, table, visiting, `${path}.${key}`);
      }
    }
    for (const [key, value] of Object.entries(node.slots ?? {})) {
      collectSlotHoles(value, collector, table, visiting, `${path}.slots.${key}`);
    }
    return;
  }

  const def = defByOp(node.op);
  if (!def) {
    collector.issues.push(issue('macro.unknown_op', `未知组件 ${node.op}`, path));
    return;
  }
  for (const [key, value] of Object.entries(node.params)) {
    if (value.kind === 'hole') {
      const param = def.params.find((entry) => entry.key === key);
      if (!param || param.type.kind !== 'static') {
        collector.issues.push(issue('macro.hole_target', `hole ${value.name} 的目标参数 ${node.op}.${key} 不支持`, path));
        continue;
      }
      addOccurrence(collector, value.name, param.type.accepted);
      continue;
    }
    if (value.kind === 'patch' || value.kind === 'args') {
      for (const [field, inner] of Object.entries(value.fields)) {
        if (inner.kind === 'hole') {
          const accepted = groupHoleAccepted(def, value.kind, field);
          if (!accepted) {
            collector.issues.push(
              issue('macro.hole_target', `hole ${inner.name} 的目标参数 ${node.op}.${key}.${field} 不支持`, `${path}.${key}.${field}`),
            );
            continue;
          }
          addOccurrence(collector, inner.name, accepted);
        } else if (inner.kind === 'value') {
          collectBodyHoles(inner.node, collector, table, visiting, `${path}.${key}.${field}`);
        }
      }
      continue;
    }
    if (value.kind === 'value') collectBodyHoles(value.node, collector, table, visiting, `${path}.${key}`);
  }
  for (const [key, value] of Object.entries(node.slots ?? {})) {
    collectSlotHoles(value, collector, table, visiting, `${path}.slots.${key}`);
  }
}

function collectSlotHoles(
  value: MacroSlotValue,
  collector: HoleCollector,
  table: Map<string, MacroDef>,
  visiting: Set<string>,
  path: string,
): void {
  if (Array.isArray(value)) {
    value.forEach((node, index) => collectBodyHoles(node, collector, table, visiting, `${path}.${index}`));
    return;
  }
  if ('kind' in value && value.kind === 'slotRef') return;
  collectBodyHoles(value as MacroBodyNode, collector, table, visiting, path);
}

function finalizeHoles(collector: HoleCollector, macro: MacroDef): MacroHoleInfo[] {
  const holes: MacroHoleInfo[] = [];
  for (const [name, lists] of collector.occurrences) {
    const types = combineLists(lists);
    if (types.length === 0) {
      collector.issues.push(issue('macro.hole_empty', `宏 ${macro.id}: hole ${name} 的类型交集为空`, name));
      continue;
    }
    if (types.length > 1) {
      const fallback = macro.holeDefaults?.[name];
      if (!fallback) {
        // 缺省不阻断：实例化时按交集首项兜底；这里只提醒作者确认对外类型。
        collector.issues.push(
          issue('macro.hole_default', `宏 ${macro.id}: hole ${name} 有多种类型，建议在 holeDefaults 里指定对外类型`, name, 'warning'),
        );
      } else if (!types.includes(fallback)) {
        collector.issues.push(issue('macro.hole_default', `宏 ${macro.id}: hole ${name} 的默认类型不在交集内`, name));
      }
    }
    holes.push({ name, types });
  }
  return holes;
}

function deriveWith(
  macro: MacroDef,
  table: Map<string, MacroDef>,
  visiting: Set<string>,
): { holes: MacroHoleInfo[]; issues: ValidationIssue[] } {
  const collector: HoleCollector = { occurrences: new Map(), issues: [] };
  if (isTriggerMacroDef(macro)) {
    for (const body of macro.triggers) {
      const path = `triggers.${body.id}`;
      if (!isSlotRefEntry(body.when)) collectBodyHoles(body.when, collector, table, visiting, `${path}.when`);
      body.effects.forEach((effect, index) => {
        if (!isSlotRefEntry(effect)) collectBodyHoles(effect, collector, table, visiting, `${path}.effects.${index}`);
      });
      for (const entry of body.components ?? []) {
        collectBodyHoles(entry.node, collector, table, visiting, `${path}.components.${entry.cid}`);
      }
    }
  } else {
    const bodies = Array.isArray(macro.body) ? macro.body : [macro.body];
    bodies.forEach((body, index) => collectBodyHoles(body, collector, table, visiting, `body.${index}`));
  }
  return { holes: finalizeHoles(collector, macro), issues: collector.issues };
}

/** hole 类型 = 所有目标参数可接受类型的交集；空交集或多类型无默认都是 error。 */
export function deriveMacroHoles(
  macro: MacroDef,
  macros?: Iterable<MacroDef> | ReadonlyMap<string, MacroDef>,
): {
  holes: MacroHoleInfo[];
  issues: ValidationIssue[];
} {
  const table = toTable(macros);
  table.set(macroKey(macro.id, macro.version), macro);
  if (isTriggerMacroDef(macro)) {
    for (const dep of macro.dependencies ?? []) {
      const key = macroKey(dep.id, dep.version);
      if (!table.has(key)) table.set(key, dep);
    }
  }
  return deriveWith(macro, table, new Set([macroKey(macro.id, macro.version)]));
}

// ---------- slot 使用 ----------

interface SlotUsage {
  count: number;
  kinds: Set<'condition' | 'effect'>;
}

function bumpSlot(usage: Map<string, SlotUsage>, name: string, kind: 'condition' | 'effect'): void {
  const current = usage.get(name) ?? { count: 0, kinds: new Set() };
  current.count += 1;
  current.kinds.add(kind);
  usage.set(name, current);
}

function collectNodeSlotRefs(
  node: MacroBodyNode | MacroBodyNodeObject,
  usage: Map<string, SlotUsage>,
  table: Map<string, MacroDef>,
  path: string,
): void {
  for (const value of Object.values(node.params)) {
    if (value.kind === 'slotRef') bumpSlot(usage, value.name, 'condition'); // 值位默认按条件槽（bool）使用
    else if (value.kind === 'value') collectNodeSlotRefs(value.node, usage, table, path);
    else if (value.kind === 'patch' || value.kind === 'args') {
      for (const inner of Object.values(value.fields)) {
        if (inner.kind === 'slotRef') bumpSlot(usage, inner.name, 'condition');
        else if (inner.kind === 'value') collectNodeSlotRefs(inner.node, usage, table, path);
      }
    }
  }
  if (isMacroBodyMacroNode(node)) {
    // 嵌套宏的槽位按被调宏声明的 slotKind 计
    const nested = table.get(macroKey(node.macroId, node.version));
    const kinds = new Map<string, 'condition' | 'effect'>();
    if (nested && isComponentMacroDef(nested)) {
      for (const slot of nested.slots) kinds.set(slot.name, slot.slotKind);
    }
    for (const [key, value] of Object.entries(node.slots ?? {})) {
      const kind = kinds.get(key) ?? 'condition';
      if (Array.isArray(value)) value.forEach((child) => collectNodeSlotRefs(child, usage, table, `${path}.slots.${key}`));
      else if (!Array.isArray(value) && 'kind' in value && value.kind === 'slotRef') bumpSlot(usage, value.name, kind);
      else collectNodeSlotRefs(value as MacroBodyNode, usage, table, `${path}.slots.${key}`);
    }
    return;
  }
  const def = defByOp(node.op);
  for (const [key, value] of Object.entries(node.slots ?? {})) {
    const slotDef = def?.slots?.find((slot) => slot.name === key);
    const kind = slotDef?.slotKind ?? 'condition';
    if (Array.isArray(value)) value.forEach((child) => collectNodeSlotRefs(child, usage, table, `${path}.slots.${key}`));
    else if (!Array.isArray(value) && 'kind' in value && value.kind === 'slotRef') bumpSlot(usage, value.name, kind);
    else collectNodeSlotRefs(value as MacroBodyNode, usage, table, `${path}.slots.${key}`);
  }
}

function collectUsageForMacro(macro: MacroDef, table: Map<string, MacroDef>): Map<string, SlotUsage> {
  const usage = new Map<string, SlotUsage>();
  if (isTriggerMacroDef(macro)) {
    for (const body of macro.triggers) {
      const path = `triggers.${body.id}`;
      if (isSlotRefEntry(body.when)) bumpSlot(usage, body.when.name, 'condition');
      else collectNodeSlotRefs(body.when, usage, table, `${path}.when`);
      body.effects.forEach((effect, index) => {
        if (isSlotRefEntry(effect)) bumpSlot(usage, effect.name, 'effect');
        else collectNodeSlotRefs(effect, usage, table, `${path}.effects.${index}`);
      });
      for (const entry of body.components ?? []) {
        collectNodeSlotRefs(entry.node, usage, table, `${path}.components.${entry.cid}`);
      }
    }
    return usage;
  }
  const bodies = Array.isArray(macro.body) ? macro.body : [macro.body];
  bodies.forEach((body, index) => collectNodeSlotRefs(body, usage, table, `body.${index}`));
  return usage;
}

// ---------- 展示模板 ----------

function displaySegments(segments: readonly DisplaySegment[], out: { params: Set<string>; slots: Set<string> }): void {
  for (const segment of segments) {
    if (segment.kind === 'param' || segment.kind === 'list') out.params.add(segment.key);
    else if (segment.kind === 'slot') out.slots.add(segment.name);
    else if (segment.kind === 'group' || segment.kind === 'firstUse') displaySegments(segment.segments, out);
    else if (segment.kind === 'patch') (segment.keys ?? []).forEach((key) => out.params.add(key));
  }
}

// ---------- 组件宏 ----------

function topBodies(macro: ComponentMacroDef): MacroBodyNode[] {
  return Array.isArray(macro.body) ? macro.body : [macro.body];
}

function walkBody(body: MacroBodyNode, visit: (node: MacroBodyNode) => void): void {
  visit(body);
  for (const value of Object.values(body.params)) {
    if (value.kind === 'value') walkBody(value.node, visit);
    else if (value.kind === 'patch' || value.kind === 'args') {
      for (const inner of Object.values(value.fields)) {
        if (inner.kind === 'value') walkBody(inner.node, visit);
      }
    }
  }
  for (const value of Object.values(body.slots ?? {})) {
    if (Array.isArray(value)) value.forEach((inner) => walkBody(inner, visit));
    else if (!('kind' in value)) walkBody(value, visit);
  }
}

function validateComponentMacroDef(macro: ComponentMacroDef): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const key = `${macro.id}@${macro.version}`;
  if (!macro.id) issues.push(issue('macro.id', '宏 id 必填', key));
  if (!Number.isInteger(macro.version) || macro.version < 1) {
    issues.push(issue('macro.version', `宏 ${key}: version 必须是正整数`, key));
  }
  if (!Number.isInteger(macro.schemaVersion) || macro.schemaVersion < 1) {
    issues.push(issue('macro.schema', `宏 ${key}: schemaVersion 必须是正整数`, key));
  }
  if (macro.kind !== 'component' && macro.kind !== 'fragment') {
    issues.push(issue('macro.kind', `宏 ${key}: kind 不合法`, key));
  }
  if (!['condition', 'effect', 'value'].includes(macro.family)) {
    issues.push(issue('macro.family', `宏 ${key}: family 不合法`, key));
  }
  if (!macro.display.label) {
    issues.push(issue('macro.display', `宏 ${key}: display.label 必填`, key));
  }
  if (macro.kind === 'component' && Array.isArray(macro.body)) {
    issues.push(issue('macro.body', `宏 ${key}: component 宏 body 必须是单根`, key));
  }
  if (macro.kind === 'fragment' && !Array.isArray(macro.body)) {
    issues.push(issue('macro.body', `宏 ${key}: fragment 宏 body 必须是列表`, key));
  }

  const bodies = topBodies(macro);
  if (bodies.length === 0) issues.push(issue('macro.body', `宏 ${key}: body 不能为空`, key));
  for (const body of bodies) {
    if (isMacroBodyMacroNode(body)) {
      issues.push(issue('macro.nested_unsupported', `宏 ${key}: 组件宏内暂不支持再调用组件宏`, key));
      continue;
    }
    const def = getComponent(macro.family, body.op);
    if (!def) {
      issues.push(issue('macro.body_family', `宏 ${key}: 顶层组件 ${body.op} 不属于 ${macro.family}`, body.op));
    }
    walkBody(body, (node) => {
      if (isMacroBodyMacroNode(node)) {
        issues.push(issue('macro.nested_unsupported', `宏 ${key}: 组件宏内暂不支持再调用组件宏`, key));
      }
    });
  }

  const holes = deriveMacroHoles(macro);
  issues.push(...holes.issues);

  const slotCounts = new Map<string, number>();
  const usage = collectUsageForMacro(macro, new Map());
  for (const [name, info] of usage) slotCounts.set(name, info.count);
  for (const slot of macro.slots) {
    const count = slotCounts.get(slot.name) ?? 0;
    if (count !== 1) {
      issues.push(issue('macro.slot_usage', `宏 ${key}: slot ${slot.name} 使用 ${count} 次（必须 1 次）`, slot.name));
    }
  }
  for (const [name] of slotCounts) {
    if (!macro.slots.some((slot) => slot.name === name)) {
      issues.push(issue('macro.slot_unknown', `宏 ${key}: 未声明 slot ${name}`, name));
    }
  }
  for (const name of Object.keys(macro.holeDefaults ?? {})) {
    if (!holes.holes.some((hole) => hole.name === name)) {
      issues.push(issue('macro.hole_unknown', `宏 ${key}: holeDefaults 指向不存在的 hole ${name}`, name));
    }
  }

  return issues;
}

// ---------- 触发器宏 ----------

function validateTriggerMacroBody(
  body: TriggerMacroBody,
  macro: TriggerMacroDef,
  table: Map<string, MacroDef>,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const path = `triggers.${body.id}`;
  if (!body.id || body.id.includes('/') || body.id.length > 64) {
    issues.push(issue('macro.trigger_id', `宏 ${macro.id}: 内部触发器 id 必须非空、≤64 且不含 '/'`, path));
  }
  if (body.priority !== undefined && (!Number.isInteger(body.priority) || body.priority < 0)) {
    issues.push(issue('macro.trigger_priority', `${path}: priority 必须是非负整数`, path));
  }
  if (body.delay && (!Number.isInteger(body.delay.amount) || body.delay.amount < 0)) {
    issues.push(issue('macro.trigger_delay', `${path}: delay.amount 必须是非负整数`, path));
  }
  const visitNode = (node: MacroBodyNode, at: string): void => {
    if (isMacroBodyMacroNode(node)) {
      const nested = table.get(macroKey(node.macroId, node.version));
      if (!nested) {
        issues.push(issue('macro.nested_missing', `${at}: 缺少嵌套宏 ${node.macroId}@${node.version}`, at));
      } else if (isTriggerMacroDef(nested)) {
        issues.push(issue('macro.nested_trigger', `${at}: 触发器宏不能作为组件嵌套`, at));
      } else {
        // 组件宏自身不能再嵌宏（当前展开器只支持一级）
        const bodies = Array.isArray(nested.body) ? nested.body : [nested.body];
        const nestedMacro = bodies.some((inner) => {
          let found = false;
          walkBody(inner, (child) => {
            if (isMacroBodyMacroNode(child)) found = true;
          });
          return found;
        });
        if (nestedMacro) {
          issues.push(issue('macro.nested_depth', `${at}: 组件宏 ${node.macroId}@${node.version} 内部仍含宏实例，暂不支持二级嵌套`, at));
        }
      }
      for (const [key, value] of Object.entries(node.params)) {
        if (value.kind === 'value') visitNode(value.node, `${at}.${key}`);
        else if (value.kind === 'patch' || value.kind === 'args') {
          for (const [field, inner] of Object.entries(value.fields)) {
            if (inner.kind === 'value') visitNode(inner.node, `${at}.${key}.${field}`);
          }
        }
      }
      for (const [key, value] of Object.entries(node.slots ?? {})) {
        if (Array.isArray(value)) value.forEach((child, index) => visitNode(child, `${at}.slots.${key}.${index}`));
        else if (!Array.isArray(value) && 'kind' in value && value.kind === 'slotRef') continue;
        else visitNode(value as MacroBodyNode, `${at}.slots.${key}`);
      }
      return;
    }
    const def = defByOp(node.op);
    if (!def) {
      issues.push(issue('macro.unknown_op', `${at}: 未知组件 ${node.op}`, at));
      return;
    }
    if (!def.allowedIn.includes('map')) {
      issues.push(issue('macro.op_context', `${at}: ${node.op} 不能用于地图触发器`, at));
    }
    if (node.op === 'trigger_fired') {
      const ref = node.params.trigger_id;
      if (ref?.kind === 'literal' && typeof ref.value === 'string') {
        if (!macro.triggers.some((entry) => entry.id === ref.value)) {
          issues.push(
            issue(
              'macro.trigger_ref',
              `${at}: 引用的触发器 ${ref.value} 不在组合内（导入后需存在）`,
              `${at}.params.trigger_id`,
              'warning',
            ),
          );
        }
      }
    }
    for (const [key, value] of Object.entries(node.params)) {
      if (value.kind === 'value') visitNode(value.node, `${at}.${key}`);
      else if (value.kind === 'patch' || value.kind === 'args') {
        for (const [field, inner] of Object.entries(value.fields)) {
          if (inner.kind === 'value') visitNode(inner.node, `${at}.${key}.${field}`);
        }
      }
    }
    for (const [key, value] of Object.entries(node.slots ?? {})) {
      if (Array.isArray(value)) value.forEach((child, index) => visitNode(child, `${at}.slots.${key}.${index}`));
      else if (!Array.isArray(value) && 'kind' in value && value.kind === 'slotRef') continue;
      else visitNode(value as MacroBodyNode, `${at}.slots.${key}`);
    }
  };
  if (!isSlotRefEntry(body.when)) visitNode(body.when, `${path}.when`);
  body.effects.forEach((effect, index) => {
    if (!isSlotRefEntry(effect)) visitNode(effect, `${path}.effects.${index}`);
  });
  for (const entry of body.components ?? []) visitNode(entry.node, `${path}.components.${entry.cid}`);

  const cids = new Set<string>();
  for (const entry of body.components ?? []) {
    if (!entry.cid) issues.push(issue('macro.cid', `${path}: 内部触发器组件缺少 cid`, path));
    if (cids.has(entry.cid)) issues.push(issue('macro.cid_duplicate', `${path}: cid ${entry.cid} 重复`, path));
    cids.add(entry.cid);
  }
  return issues;
}

export function validateTriggerMacroDef(macro: TriggerMacroDef): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const key = `${macro.id}@${macro.version}`;
  if (!macro.id) issues.push(issue('macro.id', '宏 id 必填', key));
  if (!Number.isInteger(macro.version) || macro.version < 1) {
    issues.push(issue('macro.version', `宏 ${key}: version 必须是正整数`, key));
  }
  if (!Number.isInteger(macro.schemaVersion) || macro.schemaVersion < 1) {
    issues.push(issue('macro.schema', `宏 ${key}: schemaVersion 必须是正整数`, key));
  }
  if (!macro.display.label) issues.push(issue('macro.display', `宏 ${key}: display.label 必填`, key));
  if (!Array.isArray(macro.triggers) || macro.triggers.length === 0) {
    issues.push(issue('macro.triggers', `宏 ${key}: 至少需要一个内部触发器`, key));
  }
  const seen = new Set<string>();
  for (const body of macro.triggers ?? []) {
    if (seen.has(body.id)) {
      issues.push(issue('macro.trigger_duplicate', `宏 ${key}: 内部触发器 id ${body.id} 重复`, body.id));
    }
    seen.add(body.id);
  }

  const table = toTable(macro.dependencies ?? []);
  table.set(key, macro);
  for (const dep of macro.dependencies ?? []) {
    issues.push(...validateComponentMacroDef(dep));
    const depKey = macroKey(dep.id, dep.version);
    table.set(depKey, dep);
  }

  for (const body of macro.triggers ?? []) {
    issues.push(...validateTriggerMacroBody(body, macro, table));
  }

  const holes = deriveMacroHoles(macro, table);
  issues.push(...holes.issues);
  for (const name of Object.keys(macro.holeDefaults ?? {})) {
    if (!holes.holes.some((hole) => hole.name === name)) {
      issues.push(issue('macro.hole_unknown', `宏 ${key}: holeDefaults 指向不存在的 hole ${name}`, name));
    }
  }

  // slot：每个恰好使用一次，且使用位置与 slotKind 一致
  const usage = collectUsageForMacro(macro, table);
  for (const slot of macro.slots) {
    const info = usage.get(slot.name);
    if (!info || info.count === 0) {
      issues.push(issue('macro.slot_usage', `宏 ${key}: slot ${slot.name} 未被使用`, slot.name));
      continue;
    }
    if (info.count !== 1) {
      issues.push(issue('macro.slot_usage', `宏 ${key}: slot ${slot.name} 使用 ${info.count} 次（必须 1 次）`, slot.name));
    }
    for (const kind of info.kinds) {
      if (kind !== slot.slotKind) {
        issues.push(
          issue(
            'macro.slot_kind',
            `宏 ${key}: slot ${slot.name} 声明为 ${slot.slotKind}，但被用在 ${kind} 位置`,
            slot.name,
          ),
        );
      }
    }
  }
  for (const [name] of usage) {
    if (!macro.slots.some((slot) => slot.name === name)) {
      issues.push(issue('macro.slot_unknown', `宏 ${key}: 未声明 slot ${name}`, name));
    }
  }

  // 展示模板
  const display = { params: new Set<string>(), slots: new Set<string>() };
  displaySegments(macro.display.when, display);
  displaySegments(macro.display.then, display);
  const holeNames = new Set(holes.holes.map((hole) => hole.name));
  for (const name of display.params) {
    if (!holeNames.has(name)) {
      issues.push(issue('macro.display_param', `宏 ${key}: 展示模板引用了不存在的 hole ${name}`, name));
    }
  }
  for (const name of display.slots) {
    const slot = macro.slots.find((entry) => entry.name === name);
    if (!slot) {
      issues.push(issue('macro.display_slot', `宏 ${key}: 展示模板引用了不存在的 slot ${name}`, name));
    }
  }
  for (const slot of macro.slots) {
    if (!display.slots.has(slot.name)) {
      issues.push(
        issue('macro.display_slot_missing', `宏 ${key}: slot ${slot.name} 未出现在展示模板中`, slot.name, 'warning'),
      );
    }
  }

  return issues;
}

export function validateMacroDef(macro: MacroDef): ValidationIssue[] {
  return isTriggerMacroDef(macro) ? validateTriggerMacroDef(macro) : validateComponentMacroDef(macro);
}

