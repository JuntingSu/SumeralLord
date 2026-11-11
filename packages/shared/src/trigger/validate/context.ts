// 实例校验上下文：cid 表、宏表、地图域视图与触发器 id 集合。
import type { MapView } from '../domains.js';
import type {
  ComponentNode,
  ComponentNodeObject,
  MacroDef,
  ParamValue,
  TriggerDefV4,
  ValidationIssue,
} from '../model.js';
import { isMacroInstance } from '../serialize.js';
import { issue, joinPath } from './issues.js';

export interface TriggerValidationContext {
  context: 'map' | 'terrain';
  map?: MapView;
  triggerIds: ReadonlySet<string>;
  textIds?: ReadonlySet<string>;
  varIds?: ReadonlySet<string>;
  macros: ReadonlyMap<string, MacroDef>;
  anchor?: number;
}

export interface ContextInput {
  context?: 'map' | 'terrain';
  map?: MapView;
  triggerIds?: Iterable<string>;
  textIds?: Iterable<string>;
  varIds?: Iterable<string>;
  macros?: Iterable<MacroDef>;
  anchor?: number;
}

export function macroKey(id: string, version: number): string {
  return `${id}@${version}`;
}

export function makeContext(input: ContextInput = {}): TriggerValidationContext {
  const macros = new Map<string, MacroDef>();
  for (const macro of input.macros ?? []) macros.set(macroKey(macro.id, macro.version), macro);
  return {
    context: input.context ?? 'map',
    map: input.map,
    triggerIds: new Set(input.triggerIds ?? []),
    textIds: input.textIds ? new Set(input.textIds) : undefined,
    varIds: input.varIds ? new Set(input.varIds) : undefined,
    macros,
    anchor: input.anchor,
  };
}

export function withTriggerIds(
  ctx: TriggerValidationContext,
  ids: Iterable<string>,
): TriggerValidationContext {
  return { ...ctx, triggerIds: new Set([...ctx.triggerIds, ...ids]) };
}

export interface CidEntry {
  cid: string;
  node: ComponentNodeObject;
  path: string;
}

export interface CidTable {
  entries: Map<string, CidEntry>;
  issues: ValidationIssue[];
}

type NodeVisitor = (node: ComponentNodeObject, path: string) => void;

export function walkComponent(node: ComponentNode, path: string, visit: NodeVisitor): void {
  if (isMacroInstance(node)) {
    for (const [key, value] of Object.entries(node.params ?? {})) {
      walkParamValue(value, joinPath(path, `params.${key}`), visit);
    }
    for (const [key, value] of Object.entries(node.slots ?? {})) {
      if (Array.isArray(value)) {
        value.forEach((child, index) => walkComponent(child, joinPath(path, `slots.${key}.${index}`), visit));
      } else if (value) {
        walkComponent(value, joinPath(path, `slots.${key}`), visit);
      }
    }
    return;
  }

  visit(node, path);
  for (const [key, value] of Object.entries(node.params ?? {})) {
    walkParamValue(value, joinPath(path, `params.${key}`), visit);
  }
  for (const [key, value] of Object.entries(node.slots ?? {})) {
    if (Array.isArray(value)) {
      value.forEach((child, index) => walkComponent(child, joinPath(path, `slots.${key}.${index}`), visit));
    } else if (value) {
      walkComponent(value, joinPath(path, `slots.${key}`), visit);
    }
  }
}

function walkParamValue(value: ParamValue, path: string, visit: NodeVisitor): void {
  if (value.kind === 'value') {
    walkComponent(value.node, path, visit);
  } else if (value.kind === 'patch' || value.kind === 'args') {
    for (const [key, inner] of Object.entries(value.fields)) {
      walkParamValue(inner, joinPath(path, key), visit);
    }
  }
}

function visitCid(table: CidTable, node: ComponentNodeObject, path: string): void {
  if (!node.cid) return;
  const existing = table.entries.get(node.cid);
  if (existing) {
    table.issues.push(
      issue(
        'trigger.instance.cid_duplicate',
        `cid ${node.cid} 在同一作用域内重复（另见 ${existing.path}）`,
        joinPath(path, 'cid'),
      ),
    );
    return;
  }
  table.entries.set(node.cid, { cid: node.cid, node, path });
}

export function collectCidsFromNode(root: ComponentNode, basePath: string): CidTable {
  const table: CidTable = { entries: new Map(), issues: [] };
  walkComponent(root, basePath, (node, path) => visitCid(table, node, path));
  return table;
}

export function collectTriggerCids(trigger: TriggerDefV4): CidTable {
  const table: CidTable = { entries: new Map(), issues: [] };
  walkComponent(trigger.when, joinPath(trigger.id, 'when'), (node, path) => visitCid(table, node, path));
  trigger.effects.forEach((effect, index) => {
    walkComponent(effect, joinPath(trigger.id, `effects.${index}`), (node, path) => visitCid(table, node, path));
  });
  for (const entry of trigger.components ?? []) {
    const path = joinPath(trigger.id, `components.${entry.cid}`);
    // P2：宏实例暂不进入 cid 表（P6 展开后再登记）
    if (!isMacroInstance(entry.node)) {
      if (table.entries.has(entry.cid)) {
        table.issues.push(
          issue(
            'trigger.instance.cid_duplicate',
            `cid ${entry.cid} 在同一触发器内重复（另见 ${table.entries.get(entry.cid)?.path}）`,
            path,
          ),
        );
      } else {
        table.entries.set(entry.cid, { cid: entry.cid, node: entry.node, path });
      }
    }
    walkComponent(entry.node, path, (node, nodePath) => {
      // 表项 cid 已登记；节点若重复携带同一 cid 不视为重复
      if (node === entry.node && node.cid === entry.cid) return;
      visitCid(table, node, nodePath);
    });
  }
  return table;
}

/** 收集节点内 ref_value 指向的 cid（用于环检测）。 */
export function collectCidRefs(root: ComponentNode, basePath: string): Array<{ cid: string; path: string }> {
  const refs: Array<{ cid: string; path: string }> = [];
  walkComponent(root, basePath, (node, path) => {
    if (node.op !== 'ref_value') return;
    const cid = node.params.cid;
    if (cid?.kind === 'literal' && typeof cid.value === 'string') {
      refs.push({ cid: cid.value, path: joinPath(path, 'params.cid') });
    }
  });
  return refs;
}
