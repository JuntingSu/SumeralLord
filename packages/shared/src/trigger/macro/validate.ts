// 宏定义校验（§8.3）：hole 类型交集、slot 使用、body 结构与显示。
import type {
  ComponentDef,
  MacroBodyNode,
  MacroDef,
  TypeId,
  ValidationIssue,
} from '../model.js';
import { stateArgTypeId } from '../state-paths.js';
import { getComponent } from '../spec/registry.js';
import { intersectTypes } from '../types/order.js';

function issue(code: string, message: string, path?: string): ValidationIssue {
  return { code, message, path, severity: 'error', source: 'spec' };
}

function topBodies(macro: MacroDef): MacroBodyNode[] {
  return Array.isArray(macro.body) ? macro.body : [macro.body];
}

function defByOp(op: string): ComponentDef | undefined {
  return getComponent('value', op) ?? getComponent('condition', op) ?? getComponent('effect', op);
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

const ARG_KEYS = new Set(['seat', 'tile', 'trigger', 'text', 'var']);

/** patch 字段 / args 字段上的 hole 目标可接受类型。 */
function groupHoleAccepted(def: ComponentDef, group: 'patch' | 'args', field: string): TypeId[] | null {
  if (group === 'patch') {
    const param = def.params.find((entry) => entry.key === field);
    if (!param || param.type.kind !== 'static') return null;
    return param.type.accepted;
  }
  if (!ARG_KEYS.has(field)) return null;
  return [stateArgTypeId(field as 'seat' | 'tile' | 'trigger' | 'text' | 'var')];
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

/** hole 类型 = 所有目标参数可接受类型的交集；空交集或多类型无默认都是 error。 */
export function deriveMacroHoles(macro: MacroDef): {
  holes: MacroHoleInfo[];
  issues: ValidationIssue[];
} {
  const occurrences = new Map<string, TypeId[][]>();
  const issues: ValidationIssue[] = [];

  for (const body of topBodies(macro)) {
    walkBody(body, (node) => {
      const def = defByOp(node.op);
      if (!def) {
        issues.push(issue('macro.unknown_op', `宏 ${macro.id}: 未知组件 ${node.op}`, node.op));
        return;
      }
      for (const [key, value] of Object.entries(node.params)) {
        if (value.kind === 'hole') {
          const param = def.params.find((entry) => entry.key === key);
          if (!param || param.type.kind !== 'static') {
            issues.push(
              issue('macro.hole_target', `宏 ${macro.id}: hole ${value.name} 的目标参数 ${node.op}.${key} 不支持`, key),
            );
            continue;
          }
          const list = occurrences.get(value.name) ?? [];
          list.push(param.type.accepted);
          occurrences.set(value.name, list);
          continue;
        }
        if (value.kind !== 'patch' && value.kind !== 'args') continue;
        for (const [field, inner] of Object.entries(value.fields)) {
          if (inner.kind !== 'hole') continue;
          const accepted = groupHoleAccepted(def, value.kind, field);
          if (!accepted) {
            issues.push(
              issue(
                'macro.hole_target',
                `宏 ${macro.id}: hole ${inner.name} 的目标参数 ${node.op}.${key}.${field} 不支持`,
                `${key}.${field}`,
              ),
            );
            continue;
          }
          const list = occurrences.get(inner.name) ?? [];
          list.push(accepted);
          occurrences.set(inner.name, list);
        }
      }
      if (node.listFromArg) {
        const args = node.params.args;
        const valid = args?.kind === 'args' && Object.prototype.hasOwnProperty.call(args.fields, node.listFromArg);
        if (!valid) {
          issues.push(
            issue(
              'macro.list_from_arg',
              `宏 ${macro.id}: listFromArg ${node.listFromArg} 不是路径参数`,
              node.listFromArg,
            ),
          );
        }
      }
    });
  }

  const holes: MacroHoleInfo[] = [];
  for (const [name, lists] of occurrences) {
    const types = combineLists(lists);
    if (types.length === 0) {
      issues.push(issue('macro.hole_empty', `宏 ${macro.id}: hole ${name} 的类型交集为空`, name));
      continue;
    }
    if (types.length > 1) {
      const fallback = macro.holeDefaults?.[name];
      if (!fallback) {
        issues.push(issue('macro.hole_default', `宏 ${macro.id}: hole ${name} 有多种类型，需要 holeDefaults`, name));
      } else if (!types.includes(fallback)) {
        issues.push(issue('macro.hole_default', `宏 ${macro.id}: hole ${name} 的默认类型不在交集内`, name));
      }
    }
    holes.push({ name, types });
  }
  return { holes, issues };
}

function collectSlotRefs(body: MacroBodyNode, counts: Map<string, number>): void {
  for (const value of Object.values(body.params)) {
    if (value.kind === 'slotRef') {
      counts.set(value.name, (counts.get(value.name) ?? 0) + 1);
    } else if (value.kind === 'value') {
      collectSlotRefs(value.node, counts);
    } else if (value.kind === 'patch' || value.kind === 'args') {
      for (const inner of Object.values(value.fields)) {
        if (inner.kind === 'slotRef') counts.set(inner.name, (counts.get(inner.name) ?? 0) + 1);
        else if (inner.kind === 'value') collectSlotRefs(inner.node, counts);
      }
    }
  }
  for (const value of Object.values(body.slots ?? {})) {
    if (Array.isArray(value)) value.forEach((inner) => collectSlotRefs(inner, counts));
    else if ('kind' in value) counts.set(value.name, (counts.get(value.name) ?? 0) + 1);
    else collectSlotRefs(value, counts);
  }
}

export function validateMacroDef(macro: MacroDef): ValidationIssue[] {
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
    const def = getComponent(macro.family, body.op);
    if (!def) {
      issues.push(issue('macro.body_family', `宏 ${key}: 顶层组件 ${body.op} 不属于 ${macro.family}`, body.op));
    }
  }

  const holes = deriveMacroHoles(macro);
  issues.push(...holes.issues);

  const slotCounts = new Map<string, number>();
  bodies.forEach((body) => collectSlotRefs(body, slotCounts));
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
