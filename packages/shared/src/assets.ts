// 素材库共享契约：地形/触发器组合的库级元数据 + 地形逻辑与校验。
//
// 本文件只服务“素材管理 + 地形编辑器”阶段：
// - 地形逻辑以素材版本为单位保存，不进入对局 GameState；
// - map JSON 的 terrain_refs、运行时可达判定、hash 等留到后续版本。
//
// 约定：
// - 地形逻辑使用 snake_case（与地图 JSON 一致）；库级元数据使用 camelCase（与前端一致）。
// - 邻居偏移使用轴向坐标 (dq, dr)，表示“对方格相对本格的位置”。
// - 半径上限 6，与地形编辑器的正六边形网格一致。
// - 失活字段为单值：基础地形名 / any / null（无）。
// - like 为单值：基础地形名 / null；出发格与到达格都参与失活判定。
import type { TerrainRuntimeDef } from './terrain-catalog.js';
import type { ComponentFamily, MacroDef, MacroKind, TriggerDefV4, ValidationIssue } from './trigger/model.js';
import { validateMacroDef } from './trigger/macro/validate.js';
import { normalizeTriggerDef, parseTriggerDef } from './trigger/serialize.js';
import { makeContext } from './trigger/validate/context.js';
import { validateTriggerList } from './trigger/validate/instance.js';

export const ASSET_SCHEMA_VERSION = 2 as const;
/** 地形规则版本：规则本体是 v4 TriggerDefV4 组件树。 */
export const TERRAIN_RULES_V4_VERSION = 4 as const;
export const TERRAIN_RULES_V4_LIMIT = 64;
export const REACH_RADIUS_MAX = 6;
export const ASSET_COUNTER_MAX = 1_000_000_000;
export const ASSET_NAME_MAX = 32;
export const ASSET_TAG_MAX = 16;
export const ASSET_TAG_COUNT_MAX = 5;

/** 素材完整 id 最大长度（含 terrain_ 前缀）。 */
export const ASSET_ID_MAX = 32;
/** 新地形素材的固定前缀。 */
export const TERRAIN_ASSET_PREFIX = 'terrain_';
/** 地形 id 后缀：1..24 位，允许小写字母、数字、下划线和连字符。 */
const TERRAIN_ASSET_SUFFIX_RE = /^[a-z0-9][a-z0-9_-]{0,23}$/;
/** 旧素材 id（t_/c_ + 8 位）仍必须可读；新地形 id 使用 terrain_ 前缀。 */
const LEGACY_ASSET_ID_RE = /^[a-z]_[a-z0-9]{8}$/;

export function isValidTerrainAssetIdSuffix(raw: unknown): raw is string {
  return typeof raw === 'string' && raw.length <= ASSET_ID_MAX - TERRAIN_ASSET_PREFIX.length && TERRAIN_ASSET_SUFFIX_RE.test(raw);
}

export function isValidTerrainAssetId(raw: unknown): raw is string {
  if (typeof raw !== 'string' || raw.length > ASSET_ID_MAX || !raw.startsWith(TERRAIN_ASSET_PREFIX)) {
    return false;
  }
  return isValidTerrainAssetIdSuffix(raw.slice(TERRAIN_ASSET_PREFIX.length));
}

/** 校验所有历史/当前素材 id：旧 t_/c_ 与新的 terrain_。 */
export function isValidAssetId(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  if (LEGACY_ASSET_ID_RE.test(raw)) return true;
  return isValidTerrainAssetId(raw);
}

export const ASSET_KINDS = ['terrain', 'trigger_combo'] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];

export const ASSET_SCOPES = ['mine', 'subscribed', 'community'] as const;
export type AssetScope = (typeof ASSET_SCOPES)[number];

export const ASSET_SORTS = ['recent', 'oldest', 'name_asc', 'name_desc', 'references'] as const;
export type AssetSort = (typeof ASSET_SORTS)[number];

export const TERRAIN_CONNECTIVITIES = ['FULL_BREAK', 'HALF', 'NORMAL', 'FULL_LINK'] as const;
export type TerrainConnectivity = (typeof TERRAIN_CONNECTIVITIES)[number];

/** 内置地形名（失活字段的取值来源） */
export const BUILTIN_TERRAIN_KINDS = ['plain', 'city', 'ocean', 'mountain', 'void'] as const;
export type BuiltinTerrainKind = (typeof BUILTIN_TERRAIN_KINDS)[number];

/** 失活取值：基础地形名 / 任意 / 无（null） */
export type TerrainInactivityKind = BuiltinTerrainKind | 'any';

/** 轴向偏移：dq 为 q 方向增量，dr 为 r 方向增量 */
export interface TerrainAxialOffset {
  dq: number;
  dr: number;
}

/** 标准六邻轴向增量（与行奇偶无关，固定顺序） */
export const STANDARD_REACH_OFFSETS: readonly TerrainAxialOffset[] = [
  { dq: 1, dr: 0 },
  { dq: -1, dr: 0 },
  { dq: 0, dr: 1 },
  { dq: 0, dr: -1 },
  { dq: 1, dr: -1 },
  { dq: -1, dr: 1 },
];

export interface TerrainInactivity {
  /** 进入失活：从该地形出发进入本格时失去移动力；null = 无，any = 不限出发地形 */
  enter: TerrainInactivityKind | null;
  /** 接触失活：从该地形出发移动到本格邻格时失去移动力；null = 无，any = 不限出发地形 */
  contact: TerrainInactivityKind | null;
}

export interface TerrainStyle {
  /** 贴图缺失时显示的回退色，#rrggbb */
  color: string;
  /** 是否完全透明（类似虚空）；渲染层据此跳过填充 */
  transparent: boolean;
}

export interface TerrainLogic {
  schema_version: typeof ASSET_SCHEMA_VERSION;
  connectivity: TerrainConnectivity;
  is_stronghold: boolean;
  counter: number;
  inactivity: TerrainInactivity;
  /** 失活判定时把本格当作哪个基础地形（出发格与到达格均生效）；null = 不等同 */
  like: BuiltinTerrainKind | null;
  /** 允许从哪些相对位置进入本地形；空数组表示不可进入 */
  reach_in: TerrainAxialOffset[];
  /** 站在本地形上可以走向哪些相对位置；空数组表示无法离开 */
  reach_out: TerrainAxialOffset[];
  style: TerrainStyle;
  rule_schema_version: typeof TERRAIN_RULES_V4_VERSION;
  /** 地形规则：v4 组件树；对局加载时按地形实例 anchor 编译 */
  rules: TriggerDefV4[];
}

/** 地形素材的创建/新版本请求体（贴图为 base64 data URL）：
 *  - texture 省略 = 新版本沿用上一版贴图（首版为无图）；
 *  - texture = null = 显式无图；
 *  - texture = data URL = 上传新图。preview 同理。 */
export interface TerrainAssetInput {
  /** 首次创建时可手动指定；必须是 terrain_ 前缀，总长 ≤32。省略时后端生成。 */
  id?: string;
  name: string;
  tags: string[];
  logic: TerrainLogic;
  texture?: string | null;
  preview?: string | null;
}

// ---------- 触发器组合 ----------

export const TRIGGER_COMBO_SCHEMA_VERSION = 1 as const;

/** 组合类型：条件组合 / 效果组合 / 值 */
export const COMBO_KINDS = ['condition', 'effect', 'value'] as const;
export type ComboKind = (typeof COMBO_KINDS)[number];

/** 可作为对外暴露参数的类型（有明确值语义） */
export const COMBO_PARAM_TYPES = [
  'int',
  'text',
  'bool',
  'seat',
  'owner',
  'team',
  'force',
  'tile',
  'terrain',
  'phase',
  'difficulty',
  'compare',
  'trigger',
  'textId',
  'varId',
] as const;
export type ComboParamType = (typeof COMBO_PARAM_TYPES)[number];

export const COMBO_COMPONENT_NAME_MAX = 32;
export const COMBO_DESCRIPTION_MAX = 500;
export const COMBO_PARAM_MAX = 64;
export const COMBO_PARAM_NAME_MAX = 32;
export const COMBO_MAPPING_MAX = 64;
export const COMBO_INPUT_TEXT_MAX = 4000;
export const COMBO_INPUT_SEGMENT_MAX = 2048;
export const COMBO_FRAGMENT_OBJECT_MAX = 1024;

/** int/bool 参数的文本映射：展示标签 → 实际值 */
export interface ComboParamMappingEntry {
  label: string;
  value: number | boolean;
}

/** 对外暴露的参数；value 不在这里存，未暴露槽的字面值留在 fragment 里 */
export interface ComboParam {
  id: string;
  name: string;
  type: ComboParamType;
  /** 仅 int/bool 允许；存在时第二区渲染为下拉栏 */
  mapping?: ComboParamMappingEntry[];
}

/** 第二区输入界面：文本 + 参数组件 */
export type ComboInputSegment =
  | { type: 'text'; text: string }
  | { type: 'param'; paramId: string };

/** 第一区草稿树；condition/effect 用 nodes，value 用 value */
export interface TriggerComboFragment {
  kind: ComboKind;
  nodes?: unknown[];
  value?: unknown;
}

export interface TriggerComboLogic {
  schema_version: typeof TRIGGER_COMBO_SCHEMA_VERSION;
  combo_kind: ComboKind;
  /** 地图编辑器里使用的组件名 */
  component_name: string;
  description: string;
  params: ComboParam[];
  fragment: TriggerComboFragment;
  input: ComboInputSegment[];
}

/** v2：触发器组合资产升级为通用宏库 */
export const TRIGGER_MACRO_SCHEMA_VERSION = 2 as const;

export interface TriggerMacroLogic {
  schema_version: typeof TRIGGER_MACRO_SCHEMA_VERSION;
  macro: MacroDef;
  /** 宏资产描述；随逻辑 JSON 保存，资产列表暂不展示 */
  description?: string;
}

export type TriggerAssetLogic = TriggerComboLogic | TriggerMacroLogic;

export function isTriggerMacroLogic(raw: unknown): raw is TriggerMacroLogic {
  return (
    typeof raw === 'object' &&
    raw !== null &&
    (raw as Record<string, unknown>).schema_version === TRIGGER_MACRO_SCHEMA_VERSION &&
    typeof (raw as Record<string, unknown>).macro === 'object'
  );
}

/** 触发器组合素材的创建/新版本请求体 */
export interface TriggerComboAssetInput {
  kind: 'trigger_combo';
  name: string;
  tags?: string[];
  logic: TriggerAssetLogic;
  /** 4:3 附图（480×360 PNG data URL）；省略 = 沿用上一版，null = 无附图 */
  preview?: string | null;
}

/** 素材库列表项 */
export interface AssetMeta {
  id: string;
  kind: AssetKind;
  /** 素材所属用户 id；用于前端判断“是否是自己的素材” */
  ownerId: number;
  name: string;
  author: string;
  tags: string[];
  /** 当前展示版本：mine=最新版本；subscribed=订阅钉住版本；community=最新已发布版本 */
  version: number;
  /** 展示版本的发布状态 */
  published: boolean;
  /** 该素材是否有任一已发布版本 */
  hasPublished: boolean;
  /** 最新已发布版本；从未发布为 null */
  latestPublishedVersion: number | null;
  /** 已发布地图引用条目数（本期恒为 0） */
  referenceCount: number;
  /** 当前用户是否订阅 */
  subscribed: boolean;
  /** 订阅钉住的版本；未订阅为 null */
  subscribedVersion: number | null;
  /** 订阅版本落后于最新已发布版本 */
  hasNewerVersion: boolean;
  /** 主贴图/预览图 URL；无图为 null */
  iconUrl: string | null;
  previewUrl: string | null;
  updatedAt: number;
  /** trigger_combo 宏元数据：仅当前展示版本是合法 v2 宏时填充 */
  macroKind?: MacroKind;
  /** 组件宏的 family；触发器宏为空 */
  macroFamily?: ComponentFamily;
  macroId?: string;
  macroLabel?: string;
}

export interface AssetVersionMeta {
  version: number;
  name: string;
  tags: string[];
  published: boolean;
  updatedAt: number;
  iconUrl: string | null;
  previewUrl: string | null;
}

export interface AssetDetail extends AssetMeta {
  /** 当前展示版本的逻辑；按 kind 区分地形 / 触发器组合 / 宏 */
  logic: TerrainLogic | TriggerAssetLogic | null;
  versions: AssetVersionMeta[];
}

export interface AssetListResult {
  assetList: AssetMeta[];
  total: number;
  page: number;
  pageSize: number;
}

/** 按 (素材 id, 版本) 查询 */
export interface AssetRefKey {
  id: string;
  version: number;
}

/** 批量查询结果：items 顺序与请求一致，缺失项单独返回 */
export interface AssetBatchResult {
  items: Array<AssetMeta | null>;
  missing: AssetRefKey[];
}

/** 地形解析缺失原因：素材/版本不存在、版本未发布、素材不是地形、旧版规则不支持 */
export type TerrainResolveMissingReason = 'missing' | 'unpublished' | 'not_terrain' | 'outdated';

export interface TerrainResolveMissing extends AssetRefKey {
  slot?: number;
  reason: TerrainResolveMissingReason;
}

/** 地图运行时地形解析结果 */
export interface TerrainResolveResult {
  defs: TerrainRuntimeDef[];
  missing: TerrainResolveMissing[];
}

// ---------- 轴向偏移工具 ----------

export function axialOffsetKey(offset: TerrainAxialOffset): string {
  return `${offset.dq},${offset.dr}`;
}

/** 轴向距离：max(|dq|, |dr|, |dq+dr|) */
export function axialOffsetDistance(offset: TerrainAxialOffset): number {
  return Math.max(Math.abs(offset.dq), Math.abs(offset.dr), Math.abs(offset.dq + offset.dr));
}

export function isOffsetWithinRadius(offset: TerrainAxialOffset, radius = REACH_RADIUS_MAX): boolean {
  return axialOffsetDistance(offset) <= radius;
}

/** 按 (dq, dr) 全序排序，保证序列化确定性 */
export function sortReachOffsets(offsets: readonly TerrainAxialOffset[]): TerrainAxialOffset[] {
  return [...offsets].sort((a, b) => (a.dq === b.dq ? a.dr - b.dr : a.dq - b.dq));
}

/** 标准六邻的独立副本 */
export function standardReachOffsets(): TerrainAxialOffset[] {
  return STANDARD_REACH_OFFSETS.map((o) => ({ ...o }));
}

export type ReachSide = 'in' | 'out';

export interface ReachLists {
  reach_in: TerrainAxialOffset[];
  reach_out: TerrainAxialOffset[];
}

/**
 * 邻居编辑器的双选切换：
 * - 该偏移已在所有选中列表中 → 从所有选中列表移除；
 * - 否则 → 补进所有选中列表。
 * 未选中的列表保持不变；返回按 (dq, dr) 排序的新数组。
 */
export function toggleReachOffset(
  lists: ReachLists,
  offset: TerrainAxialOffset,
  sides: readonly ReachSide[],
): ReachLists {
  const inMap = new Map(lists.reach_in.map((o) => [axialOffsetKey(o), { ...o }]));
  const outMap = new Map(lists.reach_out.map((o) => [axialOffsetKey(o), { ...o }]));
  const selected = [...new Set(sides)];
  if (selected.length === 0) {
    return {
      reach_in: sortReachOffsets([...inMap.values()]),
      reach_out: sortReachOffsets([...outMap.values()]),
    };
  }
  const key = axialOffsetKey(offset);
  const has = (side: ReachSide) => (side === 'in' ? inMap.has(key) : outMap.has(key));
  const allPresent = selected.every(has);
  for (const side of selected) {
    if (allPresent) {
      (side === 'in' ? inMap : outMap).delete(key);
    } else {
      (side === 'in' ? inMap : outMap).set(key, { dq: offset.dq, dr: offset.dr });
    }
  }
  return {
    reach_in: sortReachOffsets([...inMap.values()]),
    reach_out: sortReachOffsets([...outMap.values()]),
  };
}

// ---------- 校验 ----------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value);
}

function isValidOffset(value: unknown): value is TerrainAxialOffset {
  if (!isRecord(value)) return false;
  if (!isInteger(value.dq) || !isInteger(value.dr)) return false;
  return true;
}

export function isBuiltinTerrainKind(value: unknown): value is BuiltinTerrainKind {
  return typeof value === 'string' && (BUILTIN_TERRAIN_KINDS as readonly string[]).includes(value);
}

function validateReachList(raw: unknown, field: 'reach_in' | 'reach_out'): string | null {
  if (!Array.isArray(raw)) return `${field} 必须是数组`;
  const seen = new Set<string>();
  for (const item of raw) {
    if (!isValidOffset(item)) return `${field} 里的邻居必须是整数 (dq, dr)`;
    if (item.dq === 0 && item.dr === 0) return `${field} 不能包含 (0,0)`;
    if (!isOffsetWithinRadius(item)) return `${field} 的邻居距离不能超过 ${REACH_RADIUS_MAX}`;
    const key = axialOffsetKey(item);
    if (seen.has(key)) return `${field} 不能包含重复邻居 ${key}`;
    seen.add(key);
  }
  return null;
}

export function validateAssetName(name: unknown): string | null {
  if (typeof name !== 'string') return '地形名必须是字符串';
  const trimmed = name.trim();
  if (trimmed.length < 1 || trimmed.length > ASSET_NAME_MAX) return `地形名需为 1..${ASSET_NAME_MAX} 个字符`;
  if (/[\r\n\t]/.test(trimmed)) return '地形名不能包含换行或制表符';
  return null;
}

export function validateAssetTags(tags: unknown): string | null {
  if (!Array.isArray(tags)) return 'tag 必须是数组';
  if (tags.length > ASSET_TAG_COUNT_MAX) return `tag 最多 ${ASSET_TAG_COUNT_MAX} 个`;
  const seen = new Set<string>();
  for (const tag of tags) {
    if (typeof tag !== 'string') return 'tag 必须是字符串';
    const trimmed = tag.trim();
    if (trimmed.length < 1 || trimmed.length > ASSET_TAG_MAX) return `每个 tag 需为 1..${ASSET_TAG_MAX} 个字符`;
    if (seen.has(trimmed)) return `tag 不能重复：${trimmed}`;
    seen.add(trimmed);
  }
  return null;
}

function validateInactivityKind(raw: unknown, field: string): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'string') return `${field} 必须是基础地形名、any 或 null`;
  if (raw !== 'any' && !isBuiltinTerrainKind(raw)) {
    return `${field} 只能是五个基础地形之一、any 或 null`;
  }
  return null;
}

function validateInactivity(raw: unknown): string | null {
  if (!isRecord(raw)) return '失活设置必须是对象';
  const enterError = validateInactivityKind(raw.enter, '进入失活');
  if (enterError) return enterError;
  return validateInactivityKind(raw.contact, '接触失活');
}

function validateLike(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (!isBuiltinTerrainKind(raw)) return '失活等同只能是五个基础地形之一或 null';
  return null;
}

function validateStyle(raw: unknown): string | null {
  if (!isRecord(raw)) return '样式必须是对象';
  if (typeof raw.color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(raw.color)) {
    return '样式颜色必须是 #rrggbb';
  }
  if (typeof raw.transparent !== 'boolean') return '样式 transparent 必须是布尔值';
  return null;
}

/** 地形规则模板校验上下文：不绑定具体实例，运行时按真实地块编译。 */
function terrainRuleContext() {
  return makeContext({ context: 'terrain' });
}

/** 校验 v4 地形规则列表；返回带 path 的 issue（结构错误也按 issue 返回）。 */
export function validateTerrainRulesV4(rules: unknown): ValidationIssue[] {
  const structural = (message: string): ValidationIssue[] => [
    { code: 'terrain.rules.structure', message, path: 'rules', severity: 'error', source: 'instance' },
  ];
  if (!Array.isArray(rules)) return structural('地形规则必须是数组');
  if (rules.length > TERRAIN_RULES_V4_LIMIT) return structural(`地形规则最多 ${TERRAIN_RULES_V4_LIMIT} 条`);
  let parsed: TriggerDefV4[];
  try {
    parsed = rules.map((rule) => parseTriggerDef(rule));
  } catch (error) {
    return structural(`地形规则结构非法：${error instanceof Error ? error.message : String(error)}`);
  }
  return validateTriggerList(parsed, terrainRuleContext());
}

/** 校验地形逻辑；返回错误消息，合法返回 null */
export function validateTerrainLogic(raw: unknown): string | null {
  if (!isRecord(raw)) return '地形逻辑必须是对象';
  if (raw.schema_version !== ASSET_SCHEMA_VERSION) return `地形逻辑 schema_version 必须为 ${ASSET_SCHEMA_VERSION}`;
  if (!(TERRAIN_CONNECTIVITIES as readonly string[]).includes(raw.connectivity as string)) {
    return '连通性取值非法';
  }
  const connectivity = raw.connectivity as TerrainConnectivity;
  if (typeof raw.is_stronghold !== 'boolean') return '据点性必须是布尔值';
  if (!isInteger(raw.counter) || raw.counter < 0 || raw.counter > ASSET_COUNTER_MAX) {
    return `反击次数必须是 0..${ASSET_COUNTER_MAX} 的整数`;
  }
  if (connectivity === 'FULL_BREAK' && raw.is_stronghold) return '全断地形不能设为据点';
  if (connectivity === 'FULL_BREAK' && raw.counter !== 0) return '全断地形的反击次数必须为 0';

  const inactivityError = validateInactivity(raw.inactivity);
  if (inactivityError) return inactivityError;
  const likeError = validateLike(raw.like);
  if (likeError) return likeError;
  const reachInError = validateReachList(raw.reach_in, 'reach_in');
  if (reachInError) return reachInError;
  const reachOutError = validateReachList(raw.reach_out, 'reach_out');
  if (reachOutError) return reachOutError;
  const styleError = validateStyle(raw.style);
  if (styleError) return styleError;

  if (raw.rule_schema_version !== TERRAIN_RULES_V4_VERSION) {
    return `地形规则版本 ${String(raw.rule_schema_version)} 不受支持；旧版地形规则需用新版编辑器重新创建（当前 ${TERRAIN_RULES_V4_VERSION}）`;
  }
  const ruleIssues = validateTerrainRulesV4(raw.rules);
  const firstRuleIssue = ruleIssues.find((item) => item.severity === 'error');
  if (firstRuleIssue) return firstRuleIssue.message;
  return null;
}

/** 校验完整的创建/新版本请求体（名称、tag、逻辑） */
export function validateTerrainDraft(raw: unknown): string | null {
  if (!isRecord(raw)) return '素材内容必须是对象';
  const nameError = validateAssetName(raw.name);
  if (nameError) return nameError;
  const tagsError = validateAssetTags(raw.tags);
  if (tagsError) return tagsError;
  return validateTerrainLogic(raw.logic);
}

// ---------- 触发器组合校验 ----------

const COMBO_PARAM_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function validateComboName(raw: unknown): string | null {
  if (typeof raw !== 'string') return '组合名必须是字符串';
  const trimmed = raw.trim();
  if (trimmed.length < 1 || trimmed.length > ASSET_NAME_MAX) return `组合名需为 1..${ASSET_NAME_MAX} 个字符`;
  if (/[\r\n\t]/.test(trimmed)) return '组合名不能包含换行或制表符';
  return null;
}

export function validateComboComponentName(raw: unknown): string | null {
  if (typeof raw !== 'string') return '组件名必须是字符串';
  const trimmed = raw.trim();
  if (trimmed.length < 1 || trimmed.length > COMBO_COMPONENT_NAME_MAX) {
    return `组件名需为 1..${COMBO_COMPONENT_NAME_MAX} 个字符`;
  }
  if (/[\r\n\t]/.test(trimmed)) return '组件名不能包含换行或制表符';
  return null;
}

export function validateComboDescription(raw: unknown): string | null {
  if (typeof raw !== 'string') return '简介必须是字符串';
  if (raw.length > COMBO_DESCRIPTION_MAX) return `简介不能超过 ${COMBO_DESCRIPTION_MAX} 个字符`;
  return null;
}

function validateComboMapping(raw: unknown, type: ComboParamType): string | null {
  if (raw === undefined) return null;
  if (type !== 'int' && type !== 'bool') return '只有 int/bool 参数可以配置文本映射';
  if (!Array.isArray(raw)) return '文本映射必须是数组';
  if (raw.length < 1 || raw.length > COMBO_MAPPING_MAX) return `文本映射需为 1..${COMBO_MAPPING_MAX} 项`;
  const labels = new Set<string>();
  const values = new Set<string>();
  for (const entry of raw) {
    if (!isRecord(entry)) return '文本映射项必须是对象';
    if (typeof entry.label !== 'string') return '文本映射标签必须是字符串';
    const label = entry.label.trim();
    if (!label || label.length > COMBO_PARAM_NAME_MAX) {
      return `文本映射标签需为 1..${COMBO_PARAM_NAME_MAX} 个字符`;
    }
    if (labels.has(label)) return `文本映射标签不能重复：${label}`;
    labels.add(label);
    if (type === 'int') {
      if (!isInteger(entry.value)) return 'int 参数的映射值必须是整数';
    } else if (typeof entry.value !== 'boolean') {
      return 'bool 参数的映射值必须是 true/false';
    }
    const key = String(entry.value);
    if (values.has(key)) return `文本映射值不能重复：${key}`;
    values.add(key);
  }
  return null;
}

export function validateComboParams(raw: unknown): string | null {
  if (!Array.isArray(raw)) return '参数列表必须是数组';
  if (raw.length > COMBO_PARAM_MAX) return `参数最多 ${COMBO_PARAM_MAX} 个`;
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const entry of raw) {
    if (!isRecord(entry)) return '参数必须是对象';
    if (typeof entry.id !== 'string' || !COMBO_PARAM_ID_RE.test(entry.id)) return '参数 id 非法';
    if (ids.has(entry.id)) return `参数 id 不能重复：${entry.id}`;
    ids.add(entry.id);
    if (typeof entry.name !== 'string') return '参数名必须是字符串';
    const name = entry.name.trim();
    if (!name || name.length > COMBO_PARAM_NAME_MAX) {
      return `参数名需为 1..${COMBO_PARAM_NAME_MAX} 个字符`;
    }
    if (names.has(name)) return `参数名不能重复：${name}`;
    names.add(name);
    if (!(COMBO_PARAM_TYPES as readonly string[]).includes(entry.type as string)) {
      return `参数「${name}」类型非法`;
    }
    const mappingError = validateComboMapping(entry.mapping, entry.type as ComboParamType);
    if (mappingError) return `参数「${name}」：${mappingError}`;
  }
  return null;
}

function validateComboFragment(raw: unknown, kind: ComboKind): string | null {
  if (!isRecord(raw)) return '组合内容必须是对象';
  if (raw.kind !== kind) return '组合内容类型与组合类型不一致';
  if (kind === 'value') {
    // 草稿允许暂时没有组合值；发布时由 triggerComboPublishError 拦截
    if (raw.value === undefined || raw.value === null) return null;
    if (!isRecord(raw.value)) return '值组合缺少组合值';
    if (typeof raw.value.mode !== 'string') return '组合值必须是值组件';
    return null;
  }
  if (!Array.isArray(raw.nodes)) return '组合内容缺少组件列表';
  if (raw.nodes.length > COMBO_FRAGMENT_OBJECT_MAX) return '组合组件过多';
  return null;
}

/** 递归收集 fragment 里实际出现的 param 引用 */
export function collectComboParamRefs(value: unknown, out: Set<string>, counter = { n: 0 }): void {
  if (counter.n > COMBO_FRAGMENT_OBJECT_MAX) return;
  if (Array.isArray(value)) {
    for (const item of value) collectComboParamRefs(item, out, counter);
    return;
  }
  if (!isRecord(value)) return;
  counter.n += 1;
  if (value.mode === 'param' && typeof value.paramId === 'string') out.add(value.paramId);
  // 内联条件值等已构建的 DSL 里可能直接带 { param: id }
  if (typeof value.param === 'string') out.add(value.param);
  for (const v of Object.values(value)) collectComboParamRefs(v, out, counter);
}

export function validateComboInput(raw: unknown, params: ComboParam[]): string | null {
  if (!Array.isArray(raw)) return '第二区输入必须是数组';
  if (raw.length > COMBO_INPUT_SEGMENT_MAX) return '第二区输入片段过多';
  const ids = new Set(params.map((p) => p.id));
  let textLength = 0;
  for (const segment of raw) {
    if (!isRecord(segment)) return '第二区输入片段非法';
    if (segment.type === 'text') {
      if (typeof segment.text !== 'string') return '第二区文本片段非法';
      textLength += segment.text.length;
      if (textLength > COMBO_INPUT_TEXT_MAX) return `第二区文本不能超过 ${COMBO_INPUT_TEXT_MAX} 个字符`;
    } else if (segment.type === 'param') {
      if (typeof segment.paramId !== 'string' || !ids.has(segment.paramId)) {
        return '第二区引用了不存在的参数';
      }
    } else {
      return '第二区输入片段类型非法';
    }
  }
  return null;
}

/** 校验触发器组合逻辑；合法返回 null */
export function validateTriggerComboLogic(raw: unknown): string | null {
  if (!isRecord(raw)) return '触发器组合逻辑必须是对象';
  if (raw.schema_version !== TRIGGER_COMBO_SCHEMA_VERSION) {
    return `触发器组合 schema_version 必须为 ${TRIGGER_COMBO_SCHEMA_VERSION}`;
  }
  if (!(COMBO_KINDS as readonly string[]).includes(raw.combo_kind as string)) return '组合类型非法';
  const kind = raw.combo_kind as ComboKind;
  const componentError = validateComboComponentName(raw.component_name);
  if (componentError) return componentError;
  const descriptionError = validateComboDescription(raw.description);
  if (descriptionError) return descriptionError;
  const paramsError = validateComboParams(raw.params);
  if (paramsError) return paramsError;
  const params = raw.params as ComboParam[];
  const fragmentError = validateComboFragment(raw.fragment, kind);
  if (fragmentError) return fragmentError;
  const inputError = validateComboInput(raw.input, params);
  if (inputError) return inputError;
  const used = new Set<string>();
  collectComboParamRefs(raw.fragment, used);
  const ids = new Set(params.map((p) => p.id));
  for (const id of used) {
    if (!ids.has(id)) return `组合内容引用了不存在的参数：${id}`;
  }
  return null;
}

/** 校验 v2 宏资产逻辑；合法返回 null。 */
export function validateTriggerMacroLogic(raw: unknown): string | null {
  if (!isRecord(raw)) return '宏资产逻辑必须是对象';
  if (raw.schema_version !== TRIGGER_MACRO_SCHEMA_VERSION) {
    return `宏资产 schema_version 必须为 ${TRIGGER_MACRO_SCHEMA_VERSION}`;
  }
  if (!isRecord(raw.macro)) return '宏资产缺少 macro 定义';
  const error = validateMacroDef(raw.macro as unknown as MacroDef).find(
    (issue) => issue.severity === 'error',
  );
  return error ? error.message : null;
}

/** v2 宏逻辑原样深拷贝；不需要 v1 的暴露槽清理。 */
export function normalizeTriggerMacroLogic(raw: unknown): TriggerMacroLogic | null {
  if (!isTriggerMacroLogic(raw)) return null;
  try {
    return JSON.parse(JSON.stringify(raw)) as TriggerMacroLogic;
  } catch {
    return null;
  }
}

/** 统一入口：按 schema_version 选择 v2 宏或 v1 旧组合。 */
export function normalizeTriggerAssetLogic(raw: unknown): TriggerAssetLogic | null {
  if (isTriggerMacroLogic(raw)) return normalizeTriggerMacroLogic(raw);
  return normalizeTriggerComboLogic(raw);
}

/** 校验组合素材的创建/新版本请求体 */
export function validateTriggerComboDraft(raw: unknown): string | null {
  if (!isRecord(raw)) return '素材内容必须是对象';
  const nameError = validateComboName(raw.name);
  if (nameError) return nameError;
  const tagsError = validateAssetTags(raw.tags ?? []);
  if (tagsError) return tagsError;
  if (isTriggerMacroLogic(raw.logic)) return validateTriggerMacroLogic(raw.logic);
  return validateTriggerComboLogic(raw.logic);
}

function cleanComboNode(node: unknown): void {
  if (!isRecord(node)) return;
  if (Array.isArray(node.children)) {
    for (const child of node.children) cleanComboNode(child);
  }
  // if 条件的 else 分支 / 效果 if 的 else 分支
  if (Array.isArray(node.elseChildren)) {
    for (const child of node.elseChildren) cleanComboNode(child);
  }
  const refs = isRecord(node.refs) ? node.refs : null;
  const params = isRecord(node.params) ? node.params : null;
  if (refs && params) {
    for (const [key, ref] of Object.entries(refs)) {
      if (isRecord(ref) && ref.mode === 'param') delete params[key];
      // 内联条件值若携带草稿树，递归清理其中的参数引用
      if (isRecord(ref) && ref.mode === 'boolCond') cleanComboNode(ref.cond);
    }
    for (const key of ['init', 'param']) {
      const ref = refs[key];
      if (isRecord(ref) && ref.mode === 'param') delete params[key];
    }
  }
  const special = isRecord(node.specialValues) ? node.specialValues.value : undefined;
  if (params && isRecord(special) && special.mode === 'param') {
    delete params.value;
    delete params.value_ref;
  }
}

/** 保存前规范化：暴露参数的槽只保留 param 引用，不保留原字面值 */
export function normalizeTriggerComboLogic(raw: unknown): TriggerComboLogic | null {
  if (!isRecord(raw)) return null;
  let logic: TriggerComboLogic;
  try {
    logic = JSON.parse(JSON.stringify(raw)) as TriggerComboLogic;
  } catch {
    return null;
  }
  if (Array.isArray(logic.params)) {
    for (const param of logic.params) {
      if (isRecord(param)) delete (param as unknown as Record<string, unknown>).value;
    }
  }
  const fragment = isRecord(logic.fragment) ? logic.fragment : null;
  if (fragment && Array.isArray(fragment.nodes)) {
    for (const node of fragment.nodes) cleanComboNode(node);
  }
  if (fragment && isRecord(fragment.value)) cleanComboNode(fragment.value);
  return logic;
}

/** 发布前的完整性校验：未使用的暴露参数、未放入第二区的暴露参数都要拦截 */
export function triggerComboPublishError(raw: unknown): string | null {
  if (isTriggerMacroLogic(raw)) return validateTriggerMacroLogic(raw);
  const error = validateTriggerComboLogic(raw);
  if (error) return error;
  const logic = raw as TriggerComboLogic;
  if (logic.combo_kind === 'value') {
    if (!isRecord(logic.fragment.value)) return '值组合缺少组合值';
  } else if (!Array.isArray(logic.fragment.nodes) || logic.fragment.nodes.length === 0) {
    return logic.combo_kind === 'condition' ? '请至少添加一个条件组件' : '请至少添加一个效果组件';
  }
  const used = new Set<string>();
  collectComboParamRefs(logic.fragment, used);
  for (const param of logic.params) {
    if (!used.has(param.id)) return `参数「${param.name}」尚未在第一区使用`;
  }
  const inputParams = new Set<string>();
  let hasText = false;
  for (const segment of logic.input) {
    if (segment.type === 'param') inputParams.add(segment.paramId);
    else if (segment.text.trim()) hasText = true;
  }
  for (const id of used) {
    const param = logic.params.find((p) => p.id === id);
    if (param && !inputParams.has(id)) return `参数「${param.name}」还没有放入第二区`;
  }
  if (used.size > 0 && !hasText && inputParams.size === 0) return '第二区输入界面不能为空';
  return null;
}

// ---------- 旧数据兼容 ----------

function normalizeInactivityKind(raw: unknown): TerrainInactivityKind | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'boolean') return raw ? 'any' : null;
  if (typeof raw === 'string') {
    if (raw === 'any' || isBuiltinTerrainKind(raw)) return raw;
    return null;
  }
  if (isRecord(raw)) {
    return normalizeInactivityKind(raw.from);
  }
  if (Array.isArray(raw)) {
    if (raw.length === 0) return null;
    if (raw.some((v) => v === 'any')) return 'any';
    const first = raw.find((v) => isBuiltinTerrainKind(v));
    return isBuiltinTerrainKind(first) ? first : null;
  }
  return null;
}

function normalizeLike(raw: unknown): BuiltinTerrainKind | null {
  if (raw === null || raw === undefined) return null;
  if (isBuiltinTerrainKind(raw)) return raw;
  if (Array.isArray(raw)) {
    const first = raw.find((v) => isBuiltinTerrainKind(v));
    return isBuiltinTerrainKind(first) ? first : null;
  }
  return null;
}

function normalizeTerrainRules(raw: unknown): TriggerDefV4[] | null {
  if (!Array.isArray(raw) || raw.length > TERRAIN_RULES_V4_LIMIT) return null;
  try {
    const parsed = raw.map((rule) => parseTriggerDef(rule));
    const issues = validateTriggerList(parsed, terrainRuleContext());
    if (issues.some((item) => item.severity === 'error')) return null;
    return parsed.map((rule) => normalizeTriggerDef(rule));
  } catch {
    return null;
  }
}

/**
 * 把地形逻辑规范化为当前 schema。
 * rule_schema_version 必须是 4；旧版规则（含 v1 DSL、v0 无版本）视为不支持返回 null，
 * 由调用方给出“旧版地形规则需重新创建”的可操作提示。
 */
export function normalizeTerrainLogic(raw: unknown): TerrainLogic | null {
  if (!isRecord(raw)) return null;
  if (raw.rule_schema_version !== TERRAIN_RULES_V4_VERSION) return null;
  const rules = normalizeTerrainRules(raw.rules);
  if (!rules) return null;
  const connectivity = (TERRAIN_CONNECTIVITIES as readonly string[]).includes(raw.connectivity as string)
    ? (raw.connectivity as TerrainConnectivity)
    : 'NORMAL';
  const inactivity = isRecord(raw.inactivity) ? raw.inactivity : {};
  const style = isRecord(raw.style) ? raw.style : {};
  const color =
    typeof style.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(style.color)
      ? style.color
      : '#4a5d3a';
  const counter = isInteger(raw.counter)
    ? Math.max(0, Math.min(ASSET_COUNTER_MAX, raw.counter))
    : 1;
  return {
    schema_version: ASSET_SCHEMA_VERSION,
    connectivity,
    is_stronghold: typeof raw.is_stronghold === 'boolean' ? raw.is_stronghold : false,
    counter,
    inactivity: {
      enter: normalizeInactivityKind(inactivity.enter),
      contact: normalizeInactivityKind(inactivity.contact),
    },
    like: normalizeLike(raw.like),
    reach_in: toReachOffsets(raw.reach_in),
    reach_out: toReachOffsets(raw.reach_out),
    style: {
      color,
      transparent: typeof style.transparent === 'boolean' ? style.transparent : false,
    },
    rule_schema_version: TERRAIN_RULES_V4_VERSION,
    rules,
  };
}

/** 参与失活判定的地块身份：内置地形用 builtin，自定义地形用 like */
export interface InactivityDeparture {
  /** 地块实际是内置地形时填写；自定义地形为 null */
  builtin: BuiltinTerrainKind | null;
  /** 地块的失活等同设置；无则 null */
  like: BuiltinTerrainKind | null;
}

/**
 * 失活 T 判定：required 为目标地块的 enter/contact 值。
 * - required = null → 不触发；
 * - required = 'any' → 任意出发地形都触发（即使出发地块 like=null）；
 * - required = 基础地形 → 出发格或到达格的实际内置地形 / like 命中即触发。
 *   like 对出发格与到达格都生效。
 */
export function matchesInactivityFrom(
  required: TerrainInactivityKind | null,
  departure: InactivityDeparture,
  arrival?: InactivityDeparture,
): boolean {
  if (required === null) return false;
  if (required === 'any') return true;
  const hits = (entry: InactivityDeparture | undefined): boolean =>
    !!entry && (entry.builtin === required || entry.like === required);
  return hits(departure) || hits(arrival);
}

/** 宽松读取一个数组形式的轴向偏移（用于前端已有数据），非法项丢弃 */
export function toReachOffsets(raw: unknown): TerrainAxialOffset[] {
  if (!Array.isArray(raw)) return [];
  const out: TerrainAxialOffset[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!isValidOffset(item)) continue;
    const key = axialOffsetKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ dq: item.dq, dr: item.dr });
  }
  return sortReachOffsets(out);
}
