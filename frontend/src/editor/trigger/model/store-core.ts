// 草稿会话核心：创建/加载/提交、槽位编辑、值库/ref_value 操作。
// 纯函数层，Zustand store 只做状态编排；提交统一走 shared 校验与规范化。
import type {
  ComponentDef,
  ComponentFamily,
  ComponentNode,
  DefaultContext,
  MacroDef,
  MapView,
  TriggerDefV4,
  ValidationIssue,
  ValueLibraryEntry,
} from '@dl/shared';
import {
  getComponent,
  isMacroInstance,
  makeContext,
  normalizeComponentNode,
  validateTrigger,
  withTriggerIds,
} from '@dl/shared';
import {
  createDraftDefault,
  fromComponent,
  fromTriggerDef,
  isDraftMacro,
  removeDraftComponent,
  toTriggerDef,
  walkDraft,
  type DraftComponent,
  type DraftIds,
  type DraftNode,
  type DraftParam,
  type DraftTrigger,
} from './draft';

export interface DraftSessionContext {
  ids: DraftIds;
  defaults: DefaultContext;
  mapView: MapView;
  /** 提交/校验时的全部 trigger id（包含当前草稿） */
  triggerIds: string[];
  textIds: string[];
  varIds: string[];
  /** 当前地图已合并的宏表（map.macros），供宏实例提交校验 */
  macros: readonly MacroDef[];
}

export function createDraftTrigger(id: string, context: DraftSessionContext): DraftTrigger {
  const whenDef = getComponent('condition', 'turn_start');
  if (!whenDef) throw new Error('缺少 turn_start 组件');
  return {
    id,
    priority: 0,
    once: false,
    repeatable: false,
    when: createDraftDefault(whenDef, context.defaults, context.ids),
    effects: [],
    components: [],
  };
}

export function loadDraftTrigger(def: TriggerDefV4, ids: DraftIds): DraftTrigger {
  return fromTriggerDef(def, ids);
}

function normalizeDef(def: TriggerDefV4): TriggerDefV4 {
  const normalized: TriggerDefV4 = {
    ...def,
    when: normalizeNodeFromNode(def.when, 'condition'),
    effects: def.effects.map((effect) => normalizeNodeFromNode(effect, 'effect')),
  };
  if (def.components) {
    normalized.components = def.components.map((entry) => ({
      cid: entry.cid,
      node: isMacroInstance(entry.node)
        ? entry.node
        : getComponent('value', entry.node.op)
          ? normalizeNodeFromNode(entry.node, 'value')
          : normalizeNodeFromNode(entry.node, 'condition'),
    }));
  }
  return normalized;
}

function normalizeNodeFromNode(node: ComponentNode, family: ComponentFamily): ComponentNode {
  if (isMacroInstance(node)) return node;
  const def = getComponent(family, node.op);
  return def ? normalizeComponentNode(node, def) : node;
}

/** 提交草稿：先校验，通过后规范化；有 error 时 def 为 null。 */
export function submitDraftTrigger(
  draft: DraftTrigger,
  context: DraftSessionContext,
): { def: TriggerDefV4 | null; issues: ValidationIssue[] } {
  const def = toTriggerDef(draft);
  const validation = withTriggerIds(
    makeContext({
      context: 'map',
      map: context.mapView,
      triggerIds: context.triggerIds,
      textIds: context.textIds,
      varIds: context.varIds,
      macros: context.macros,
    }),
    context.triggerIds,
  );
  const issues = validateTrigger(def, validation);
  if (issues.some((item) => item.severity === 'error')) {
    return { def: null, issues };
  }
  return { def: normalizeDef(def), issues };
}

// ---------- 树编辑 ----------

export function findDraftNode(root: DraftComponent, uid: number): DraftComponent | undefined {
  let found: DraftComponent | undefined;
  walkDraft(root, (node) => {
    if (node.uid === uid) found = node;
  });
  return found;
}

/** 插入槽位：list 追加/指定 index，single 覆盖。 */
export function insertSlotChild(
  root: DraftComponent,
  parentUid: number,
  slot: string,
  child: DraftComponent,
  index?: number,
): boolean {
  const parent = findDraftNode(root, parentUid);
  if (!parent) return false;
  const current = parent.slots?.[slot];
  if (current === undefined) {
    parent.slots ??= {};
    parent.slots[slot] = child;
    return true;
  }
  if (Array.isArray(current)) {
    current.splice(index ?? current.length, 0, child);
    return true;
  }
  parent.slots![slot] = child;
  return true;
}

export function removeSlotChild(root: DraftComponent, uid: number): DraftComponent | null {
  const next = removeDraftComponent([root], uid);
  return next[0] ?? null;
}

export function setParamValue(node: DraftComponent, key: string, value: DraftParam): void {
  node.params[key] = value;
}

export function setPatchField(
  node: DraftComponent,
  key: string,
  field: string,
  value: DraftParam,
): boolean {
  const patch = node.params[key];
  if (patch?.kind !== 'patch') return false;
  patch.fields[field] = value;
  return true;
}

export function attachRef(node: DraftComponent, key: string, cid: string, ids: DraftIds): void {
  node.params[key] = {
    kind: 'value',
    node: {
      uid: ids.nextUid(),
      op: 'ref_value',
      params: { cid: { kind: 'literal', value: cid } },
    },
  };
}

// ---------- 值库 / 自由值 ----------

export function createFreeValue(
  def: ComponentDef,
  context: DraftSessionContext,
  cid?: string,
): DraftNode {
  const node = createDraftDefault(def, context.defaults, context.ids);
  node.cid = cid ?? context.ids.nextCid();
  return node;
}

/** 地图级 value_library 导入：复制节点并分配当前 trigger 的新 cid。 */
export function importLibraryEntry(
  entry: ValueLibraryEntry,
  context: DraftSessionContext,
): DraftNode {
  const draft = fromComponent(entry.node, context.ids);
  if (isDraftMacro(draft)) throw new Error('值库条目不能是宏');
  draft.cid = context.ids.nextCid();
  return draft;
}

/** 引用目标输出类型（供 picker 过滤与失效检测）。 */
export function freeValueCids(components: readonly DraftComponent[]): string[] {
  const cids: string[] = [];
  for (const component of components) {
    walkDraft(component, (node) => {
      if (!isDraftMacro(node) && node.cid) cids.push(node.cid);
    });
  }
  return cids;
}
