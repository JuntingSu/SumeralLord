// 编辑器树操作：查找、遍历、参数读写、值库引用解析。
import type { ComponentDef, ComponentFamily, MacroDef } from '@dl/shared';
import { getComponent } from '@dl/shared';
import type {
  EditorComponentNode,
  EditorDoc,
  EditorMacroNode,
  EditorNode,
  EditorParam,
  EditorSlotRef,
  EditorSlotValue,
  UidAllocator,
} from './types';
import { createSeededAllocator, isSlotEntry } from './types';

export function isMacroNode(node: EditorNode): node is EditorMacroNode {
  return node.kind === 'macro';
}

export function isComponentNode(node: EditorNode): node is EditorComponentNode {
  return node.kind === 'component';
}

export function isSlotRef(value: EditorSlotValue | undefined): value is EditorSlotRef {
  return !!value && !Array.isArray(value) && value.kind === 'slotRef';
}

export function nodeDef(node: EditorNode): ComponentDef | undefined {
  if (isMacroNode(node)) return undefined;
  return getComponent(node.family, node.op);
}

/** 组件节点的 cid；宏节点没有。 */
export function nodeCid(node: EditorNode): string | undefined {
  return isComponentNode(node) ? node.cid : undefined;
}

/** 宏节点没有 family 字段；由宏表解析。 */
export function familyOf(node: EditorNode, macros: readonly MacroDef[]): ComponentFamily {
  if (isComponentNode(node)) return node.family;
  const def = macros.find((macro) => macro.id === node.macroId && macro.version === node.version);
  if (!def || def.kind === 'trigger') return 'effect';
  return def.family;
}

// ---------- 遍历 ----------

export function walkNode(node: EditorNode, visit: (node: EditorNode) => void, seen = new Set<string>()): void {
  if (seen.has(node.uid)) return;
  seen.add(node.uid);
  visit(node);
  for (const param of Object.values(node.params)) walkParam(param, visit, seen);
  for (const slot of Object.values(node.slots ?? {})) {
    walkSlot(slot, (child) => walkNode(child, visit, seen));
  }
}

function walkSlot(slot: EditorSlotValue | undefined, visit: (node: EditorNode) => void): void {
  if (!slot || isSlotRef(slot)) return;
  if (Array.isArray(slot)) slot.forEach(visit);
  else visit(slot);
}

function walkParam(param: EditorParam, visit: (node: EditorNode) => void, seen: Set<string>): void {
  if (param.kind === 'value') walkNode(param.node, visit, seen);
  else if (param.kind === 'patch' || param.kind === 'args') {
    for (const inner of Object.values(param.fields)) walkParam(inner, visit, seen);
  }
}

export function walkDoc(doc: EditorDoc, visit: (node: EditorNode) => void): void {
  const seen = new Set<string>();
  if (doc.condition) walkNode(doc.condition, visit, seen);
  effectNodes(doc).forEach((node) => walkNode(node, visit, seen));
  doc.free.forEach((node) => walkNode(node, visit, seen));
  doc.values.forEach((node) => walkNode(node, visit, seen));
}

/** 文档里已占用的 uid / cid。 */
/** 效果区里的真节点（插槽占位不是节点）。 */
export function effectNodes(doc: EditorDoc): EditorNode[] {
  return doc.effects.filter((entry): entry is EditorNode => !isSlotEntry(entry));
}

/** 效果区里所有条目，含插槽占位，按显示顺序。 */
export function effectEntries(doc: EditorDoc) {
  return doc.effects;
}

export function docIds(doc: EditorDoc): { uids: string[]; cids: string[] } {
  const uids: string[] = [];
  const cids: string[] = [];
  walkDoc(doc, (node) => {
    uids.push(node.uid);
    const cid = nodeCid(node);
    if (cid) cids.push(cid);
  });
  return { uids, cids };
}

/** 载入既有文档时使用：新节点不会再领到重复 uid。 */
export function createDocAllocator(doc: EditorDoc, extraUids: Iterable<string> = []): UidAllocator {
  const ids = docIds(doc);
  return createSeededAllocator([...ids.uids, ...extraUids], ids.cids);
}

export function findNode(doc: EditorDoc, uid: string): EditorNode | undefined {
  let found: EditorNode | undefined;
  walkDoc(doc, (node) => {
    if (!found && node.uid === uid) found = node;
  });
  return found;
}

/** 值库 master（doc.values）里的节点；参数里的同 uid 只是引用。 */
export function findValueMaster(doc: EditorDoc, uid: string): EditorNode | undefined {
  return doc.values.find((node) => node.uid === uid);
}

/** 解析参数里的值引用：优先取值库 master，找不到时退回参数内节点。 */
export function resolveValueNode(doc: EditorDoc, node: EditorNode): EditorNode {
  if (isMacroNode(node)) return node;
  return findValueMaster(doc, node.uid) ?? node;
}

export function collectValueMasters(doc: EditorDoc): Map<string, EditorNode> {
  return new Map(doc.values.map((node) => [node.uid, node]));
}

// ---------- 参数路径 ----------

export function getParamAt(node: EditorNode, path: string): EditorParam | undefined {
  const parts = path.split('.');
  if (parts.length === 1) return node.params[parts[0]];
  const [groupKey, field] = parts;
  const group = node.params[groupKey];
  if (group?.kind === 'patch' || group?.kind === 'args') return group.fields[field];
  return undefined;
}

export function setParamAt(node: EditorNode, path: string, value: EditorParam | undefined): void {
  const parts = path.split('.');
  if (parts.length === 1) {
    if (value) node.params[parts[0]] = value;
    else delete node.params[parts[0]];
    return;
  }
  const [groupKey, field] = parts;
  let group = node.params[groupKey];
  if (group?.kind !== 'patch' && group?.kind !== 'args') {
    group = { kind: 'patch', fields: {} };
    node.params[groupKey] = group;
  }
  if (value) (group as { fields: Record<string, EditorParam> }).fields[field] = value;
  else delete (group as { fields: Record<string, EditorParam> }).fields[field];
}

/** 参数路径是否指向 patch 组字段。 */
export function isPatchPath(path: string): boolean {
  return path.startsWith('patch.');
}

/** 参数路径对应的 ParamDef key（用于标签/类型）。 */
export function paramKeyOf(path: string): string {
  const parts = path.split('.');
  return parts.length > 1 ? parts[1] : parts[0];
}

// ---------- 值引用统计 ----------

/** 所有被参数引用的值库 uid（自由值/嵌套值都算“已附加”）。 */
export function collectAttachedValueUids(doc: EditorDoc): Set<string> {
  const masters = collectValueMasters(doc);
  const attached = new Set<string>();
  const seen = new Set<string>();
  const visit = (node: EditorNode): void => {
    if (seen.has(node.uid)) return;
    seen.add(node.uid);
    for (const param of Object.values(node.params)) {
      if (param.kind === 'value') {
        if (masters.has(param.node.uid)) attached.add(param.node.uid);
        visit(param.node);
      } else if (param.kind === 'patch' || param.kind === 'args') {
        for (const inner of Object.values(param.fields)) {
          if (inner.kind === 'value') {
            if (masters.has(inner.node.uid)) attached.add(inner.node.uid);
            visit(inner.node);
          }
        }
      }
    }
    for (const slot of Object.values(node.slots ?? {})) {
      walkSlot(slot, visit);
    }
  };
  if (doc.condition) visit(doc.condition);
  effectNodes(doc).forEach(visit);
  doc.free.forEach(visit);
  doc.values.forEach(visit);
  return attached;
}

/** 结构区（when/effects）可达的值库 uid；free 不参与序列化。 */
export function collectSerializableValueUids(doc: EditorDoc): Set<string> {
  const masters = collectValueMasters(doc);
  const out = new Set<string>();
  const visit = (node: EditorNode, seen: Set<string>): void => {
    if (seen.has(node.uid)) return;
    seen.add(node.uid);
    for (const param of Object.values(node.params)) {
      if (param.kind === 'value') {
        const target = masters.get(param.node.uid);
        if (target) {
          if (!out.has(target.uid)) {
            out.add(target.uid);
            visit(target, seen);
          }
        } else {
          visit(param.node, seen);
        }
      } else if (param.kind === 'patch' || param.kind === 'args') {
        for (const inner of Object.values(param.fields)) {
          if (inner.kind === 'value') {
            const target = masters.get(inner.node.uid);
            if (target) {
              if (!out.has(target.uid)) {
                out.add(target.uid);
                visit(target, seen);
              }
            } else {
              visit(inner.node, seen);
            }
          }
        }
      }
    }
    for (const slot of Object.values(node.slots ?? {})) {
      walkSlot(slot, (child) => visit(child, seen));
    }
  };
  const seen = new Set<string>();
  if (doc.condition) visit(doc.condition, seen);
  effectNodes(doc).forEach((node) => visit(node, seen));
  return out;
}

/** 结构区里 ref_value 引用的 cid 集合。 */
export function collectReferencedCids(doc: EditorDoc): Set<string> {
  const masters = collectValueMasters(doc);
  const cids = new Set<string>();
  const seen = new Set<string>();
  const visit = (node: EditorNode): void => {
    if (seen.has(node.uid)) return;
    seen.add(node.uid);
    if (isComponentNode(node) && node.op === 'ref_value') {
      const cid = node.params.cid;
      if (cid?.kind === 'literal' && typeof cid.value === 'string') cids.add(cid.value);
    }
    for (const param of Object.values(node.params)) {
      if (param.kind === 'value') {
        const target = masters.get(param.node.uid);
        visit(target ?? param.node);
      } else if (param.kind === 'patch' || param.kind === 'args') {
        for (const inner of Object.values(param.fields)) {
          if (inner.kind === 'value') {
            const target = masters.get(inner.node.uid);
            visit(target ?? inner.node);
          }
        }
      }
    }
    for (const slot of Object.values(node.slots ?? {})) {
      walkSlot(slot, visit);
    }
  };
  if (doc.condition) visit(doc.condition);
  effectNodes(doc).forEach(visit);
  return cids;
}

/** 值是否被任何参数引用（删除保护）。 */
export function isValueReferenced(doc: EditorDoc, uid: string): boolean {
  return collectAttachedValueUids(doc).has(uid);
}

export interface ValueReference {
  ownerUid: string;
  path: string;
}

/** 找到第一个引用该值的参数位置。 */
export function findValueReference(doc: EditorDoc, uid: string): ValueReference | undefined {
  let found: ValueReference | undefined;
  const visit = (node: EditorNode): void => {
    if (found) return;
    for (const [key, param] of Object.entries(node.params)) {
      if (param.kind === 'value' && param.node.uid === uid) {
        found = { ownerUid: node.uid, path: key };
        return;
      }
      if (param.kind === 'patch' || param.kind === 'args') {
        for (const [field, inner] of Object.entries(param.fields)) {
          if (inner.kind === 'value' && inner.node.uid === uid) {
            found = { ownerUid: node.uid, path: `${key}.${field}` };
            return;
          }
        }
      }
    }
    for (const slot of Object.values(node.slots ?? {})) {
      walkSlot(slot, visit);
    }
  };
  if (doc.condition) visit(doc.condition);
  effectNodes(doc).forEach(visit);
  doc.free.forEach(visit);
  doc.values.forEach(visit);
  return found;
}

/** 值被几次参数引用（值行“已引用 ×N”）。 */
export function countValueReferences(doc: EditorDoc, uid: string): number {
  let count = 0;
  const masters = collectValueMasters(doc);
  const seen = new Set<string>();
  const visit = (node: EditorNode): void => {
    if (seen.has(node.uid)) return;
    seen.add(node.uid);
    for (const param of Object.values(node.params)) {
      if (param.kind === 'value') {
        if (param.node.uid === uid) count += 1;
        visit(masters.get(param.node.uid) ?? param.node);
      } else if (param.kind === 'patch' || param.kind === 'args') {
        for (const inner of Object.values(param.fields)) {
          if (inner.kind === 'value') {
            if (inner.node.uid === uid) count += 1;
            visit(masters.get(inner.node.uid) ?? inner.node);
          }
        }
      }
    }
    for (const slot of Object.values(node.slots ?? {})) {
      walkSlot(slot, visit);
    }
  };
  if (doc.condition) visit(doc.condition);
  effectNodes(doc).forEach(visit);
  doc.free.forEach(visit);
  doc.values.forEach(visit);
  return count;
}

// ---------- 变更 ----------

export function insertSlotChild(
  parent: EditorNode,
  slot: string,
  child: EditorNode,
  index?: number,
): void {
  const current = parent.slots[slot];
  if (current === undefined || isSlotRef(current)) {
    parent.slots[slot] = child;
    return;
  }
  if (Array.isArray(current)) {
    const at = index === undefined ? current.length : Math.max(0, Math.min(current.length, index));
    current.splice(at, 0, child);
    return;
  }
  parent.slots[slot] = child;
}

/** 从文档任意位置移除 uid；返回是否移除。 */
export function removeUid(doc: EditorDoc, uid: string): boolean {
  if (doc.condition?.uid === uid) {
    doc.condition = null;
    return true;
  }
  const effectIndex = doc.effects.findIndex((node) => node.uid === uid);
  if (effectIndex >= 0) {
    doc.effects.splice(effectIndex, 1);
    return true;
  }
  const freeIndex = doc.free.findIndex((node) => node.uid === uid);
  if (freeIndex >= 0) {
    doc.free.splice(freeIndex, 1);
    return true;
  }
  const valueIndex = doc.values.findIndex((node) => node.uid === uid);
  if (valueIndex >= 0) {
    doc.values.splice(valueIndex, 1);
    return true;
  }
  return removeNested(doc, uid);
}

function removeNested(doc: EditorDoc, uid: string): boolean {
  const roots: EditorNode[] = [
    ...(doc.condition ? [doc.condition] : []),
    ...effectNodes(doc),
    ...doc.free,
    ...doc.values,
  ];
  for (const root of roots) {
    if (removeFromNode(root, uid, new Set())) return true;
  }
  return false;
}

function removeFromNode(node: EditorNode, uid: string, seen: Set<string>): boolean {
  if (seen.has(node.uid)) return false;
  seen.add(node.uid);
  for (const [key, param] of Object.entries(node.params)) {
    if (param.kind === 'value') {
      if (param.node.uid === uid) {
        delete node.params[key];
        return true;
      }
      if (removeFromNode(param.node, uid, seen)) return true;
    } else if (param.kind === 'patch' || param.kind === 'args') {
      for (const [field, inner] of Object.entries(param.fields)) {
        if (inner.kind === 'value') {
          if (inner.node.uid === uid) {
            delete param.fields[field];
            return true;
          }
          if (removeFromNode(inner.node, uid, seen)) return true;
        }
      }
    }
  }
  for (const [slot, value] of Object.entries(node.slots ?? {})) {
    if (!value) continue;
    if (Array.isArray(value)) {
      const index = value.findIndex((child) => child.uid === uid);
      if (index >= 0) {
        value.splice(index, 1);
        return true;
      }
      for (const child of value) {
        if (removeFromNode(child, uid, seen)) return true;
      }
    } else if (isSlotRef(value)) {
      continue;
    } else {
      if (value.uid === uid) {
        delete node.slots[slot];
        return true;
      }
      if (removeFromNode(value, uid, seen)) return true;
    }
  }
  return false;
}

/** 深拷贝子树并重写 uid；可选重写 cid 与 ref_value 引用。 */
export function cloneNode(node: EditorNode, ids: UidAllocator, remapCid = false): EditorNode {
  const copy = JSON.parse(JSON.stringify(node)) as EditorNode;
  const cidMap = new Map<string, string>();
  if (remapCid) {
    walkNode(copy, (child) => {
      if (isComponentNode(child) && child.cid) cidMap.set(child.cid, ids.nextCid());
    });
  }
  const rewrite = (target: EditorNode): void => {
    target.uid = ids.nextUid();
    if (isComponentNode(target) && target.cid && cidMap.has(target.cid)) {
      target.cid = cidMap.get(target.cid);
    }
    if (isComponentNode(target) && target.op === 'ref_value') {
      const cidParam = target.params.cid;
      if (cidParam?.kind === 'literal' && typeof cidParam.value === 'string') {
        const nextCid = cidMap.get(cidParam.value);
        if (nextCid) cidParam.value = nextCid;
      }
    }
    for (const param of Object.values(target.params)) rewriteParam(param);
    for (const slot of Object.values(target.slots ?? {})) {
      if (!slot || isSlotRef(slot)) continue;
      if (Array.isArray(slot)) slot.forEach(rewrite);
      else rewrite(slot);
    }
  };
  const rewriteParam = (param: EditorParam): void => {
    if (param.kind === 'value') rewrite(param.node);
    else if (param.kind === 'patch' || param.kind === 'args') {
      for (const inner of Object.values(param.fields)) rewriteParam(inner);
    }
  };
  rewrite(copy);
  return copy;
}

/** 参数值引用 stub：只保留定位信息，渲染/序列化都走 master。 */
export function valueRefStub(master: EditorNode): EditorParam {
  if (isMacroNode(master)) return { kind: 'value', node: master };
  return {
    kind: 'value',
    node: {
      kind: 'component',
      uid: master.uid,
      family: master.family,
      op: master.op,
      params: {},
      slots: {},
    },
  };
}
