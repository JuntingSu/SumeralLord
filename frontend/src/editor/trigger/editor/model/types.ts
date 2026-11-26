// 触发器编辑器内部模型：EditorDoc 只在编辑器内存在，提交时转成 shared v4 类型。
import type {
  ComponentDisplay,
  ComponentFamily,
  LiteralValue,
  MacroDef,
  MacroKind,
  ParamModifier,
  SlotDef,
  TriggerDelayV4,
  TypeId,
} from '@dl/shared';

/** 参数实例：literal / 值组件引用 / 修饰符 / patch 组 / args 组 / 宏洞 / 槽引用。 */
export type EditorParam =
  | { kind: 'literal'; type?: TypeId; value: LiteralValue }
  | { kind: 'value'; node: EditorNode }
  | { kind: 'modifier'; modifier: ParamModifier }
  | { kind: 'patch'; fields: Record<string, EditorParam> }
  | { kind: 'args'; fields: Record<string, EditorParam> }
  | { kind: 'hole'; name: string }
  | { kind: 'slotRef'; name: string };

/** 宏 body 里“使用槽位”的槽引用；仅宏 profile 产生。 */
export interface EditorSlotRef {
  kind: 'slotRef';
  name: string;
}

export type EditorSlotValue = EditorNode | EditorNode[] | EditorSlotRef;

export interface EditorComponentNode {
  kind: 'component';
  /** 编辑器本地 id，不序列化 */
  uid: string;
  family: ComponentFamily;
  op: string;
  /** trigger 作用域引用 id；只有值库条目会分配 */
  cid?: string;
  params: Record<string, EditorParam>;
  slots: Record<string, EditorSlotValue | undefined>;
}

export interface EditorMacroNode {
  kind: 'macro';
  uid: string;
  macroId: string;
  version: number;
  params: Record<string, EditorParam>;
  slots: Record<string, EditorSlotValue | undefined>;
}

export type EditorNode = EditorComponentNode | EditorMacroNode;

export interface EditorSelection {
  /** 值编辑区当前编辑的值（值库 master uid） */
  valueUid: string | null;
  /** 嵌套值面包屑；最后一项是当前编辑值 */
  valueTrail: string[];
}

/**
 * 效果区里的插槽占位：整条效果由调用方提供的 slot 填充（仅宏态可产生）。
 * 不进地图/地形触发器，序列化时转成 MacroSlotRef。
 */
export interface EditorSlotEntry {
  kind: 'slotEntry';
  uid: string;
  name: string;
}

export type EditorEffectEntry = EditorNode | EditorSlotEntry;

export function isSlotEntry(entry: EditorEffectEntry): entry is EditorSlotEntry {
  return 'kind' in entry && entry.kind === 'slotEntry';
}

export interface EditorDoc {
  condition: EditorNode | null;
  /** 整段条件由条件插槽占位（此时 condition 为 null） */
  conditionSlot?: string | null;
  effects: EditorEffectEntry[];
  /** 条件/效果新建后的游离区；永远不序列化 */
  free: EditorNode[];
  /** 值库：所有值组件（含嵌套值）都在这里，参数通过 uid 引用 master */
  values: EditorNode[];
  /** 地图/宏 profile 可用的宏表；提交时由宿主合并回 map.macros */
  macros: MacroDef[];
  selection: EditorSelection;
}

export type EditorContext = 'map' | 'terrain' | 'macro';

export type EditorFocus =
  | { kind: 'conditionArea' }
  | { kind: 'conditionSlot'; nodeUid: string; slot: string }
  | { kind: 'effectArea'; index: number }
  | { kind: 'effectSlot'; nodeUid: string; slot: string }
  | { kind: 'valueParam'; nodeUid: string; paramPath: string; accepted: TypeId[] }
  | { kind: 'valueList' }
  | { kind: 'free' }
  | null;

export interface EditorIssue {
  code: string;
  severity: 'error' | 'warning';
  message: string;
  nodeUid?: string;
  paramPath?: string;
  global?: boolean;
}

// ---------- 宿主元数据 ----------

export interface TriggerMeta {
  id: string;
  priority: number;
  once: boolean;
  repeatable: boolean;
  delay?: TriggerDelayV4 | null;
  isNew?: boolean;
}

export interface TerrainRuleMeta {
  ruleId: string;
}

export interface MacroMeta {
  id: string;
  version: number;
  schemaVersion: number;
  kind: MacroKind;
  family: ComponentFamily;
  slots: SlotDef[];
  display: ComponentDisplay;
  holeDefaults?: Record<string, TypeId>;
  /** 编辑期草稿：已创建但尚未进入宏体的参数洞；不序列化 */
  orphanHoles?: string[];
}

export type HostMeta = TriggerMeta | TerrainRuleMeta | MacroMeta;

// ---------- id 分配 ----------

export interface UidAllocator {
  nextUid(): string;
  nextCid(): string;
}

/**
 * 续接已有 id 的分配器：从既有 uid / cid 的最大序号往后发。
 * 编辑器载入既有内容时必须用它，否则新节点会领到已经存在的 uid
 * （React 按 uid 复用节点，表现为两个东西互相串改）。
 */
export function createSeededAllocator(
  usedUids: Iterable<string> = [],
  usedCids: Iterable<string> = [],
): UidAllocator {
  let uid = 0;
  let cid = 0;
  for (const value of usedUids) {
    const match = /(?:^|_)n(\d+)$/.exec(value);
    if (match) uid = Math.max(uid, Number(match[1]));
  }
  for (const value of usedCids) {
    const match = /^v(\d+)$/.exec(value);
    if (match) cid = Math.max(cid, Number(match[1]));
  }
  return {
    nextUid: () => `n${++uid}`,
    nextCid: () => `v${++cid}`,
  };
}

/** uid 只在编辑器内使用；cid 是 trigger 作用域引用，使用 v1、v2… */
export function createAllocator(usedCids: Iterable<string> = []): UidAllocator {
  return createSeededAllocator([], usedCids);
}

export function emptySelection(): EditorSelection {
  return { valueUid: null, valueTrail: [] };
}

export function emptyDoc(): EditorDoc {
  return {
    condition: null,
    effects: [],
    free: [],
    values: [],
    macros: [],
    selection: emptySelection(),
  };
}
