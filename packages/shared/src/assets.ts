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
// - like 为单值：基础地形名 / null；仅在该地块作为出发地形时用于失活判定。
import {
  TERRAIN_RULE_SCHEMA_VERSION,
  allowedTerrainTileKeys,
  validateTerrainRules,
} from './terrain-rules.js';
import type { TerrainRule } from './terrain-rules.js';
import type { TerrainRuntimeDef } from './terrain-catalog.js';

export const ASSET_SCHEMA_VERSION = 2 as const;
export const REACH_RADIUS_MAX = 6;
export const ASSET_COUNTER_MAX = 1_000_000_000;
export const ASSET_NAME_MAX = 32;
export const ASSET_TAG_MAX = 16;
export const ASSET_TAG_COUNT_MAX = 5;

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
  /** 失活判定时把本格当作哪个基础地形（仅出发地形角色）；null = 不等同 */
  like: BuiltinTerrainKind | null;
  /** 允许从哪些相对位置进入本地形；空数组表示不可进入 */
  reach_in: TerrainAxialOffset[];
  /** 站在本地形上可以走向哪些相对位置；空数组表示无法离开 */
  reach_out: TerrainAxialOffset[];
  style: TerrainStyle;
  rule_schema_version: typeof TERRAIN_RULE_SCHEMA_VERSION;
  /** 地形触发器规则（本期只存不跑） */
  rules: TerrainRule[];
}

/** 地形素材的创建/新版本请求体（贴图为 base64 data URL）：
 *  - texture 省略 = 新版本沿用上一版贴图（首版为无图）；
 *  - texture = null = 显式无图；
 *  - texture = data URL = 上传新图。preview 同理。 */
export interface TerrainAssetInput {
  name: string;
  tags: string[];
  logic: TerrainLogic;
  texture?: string | null;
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
  /** 当前展示版本的逻辑；触发器组合本期为 null */
  logic: TerrainLogic | null;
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

/** 地形解析缺失原因：素材/版本不存在、版本未发布、素材不是地形 */
export type TerrainResolveMissingReason = 'missing' | 'unpublished' | 'not_terrain';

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

  if (raw.rule_schema_version !== TERRAIN_RULE_SCHEMA_VERSION) {
    return `地形规则 schema_version 必须为 ${TERRAIN_RULE_SCHEMA_VERSION}`;
  }
  const allowedTiles = allowedTerrainTileKeys(
    raw.reach_in as TerrainAxialOffset[],
    raw.reach_out as TerrainAxialOffset[],
  );
  return validateTerrainRules(raw.rules, { allowedTiles });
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

/**
 * 把旧版地形逻辑（schema 1：enter.from 数组、contact 布尔值、无 like）规范化为当前 schema。
 * 读取旧素材时使用；保存时始终写当前 schema。
 */
export function normalizeTerrainLogic(raw: unknown): TerrainLogic | null {
  if (!isRecord(raw)) return null;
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
    rule_schema_version: TERRAIN_RULE_SCHEMA_VERSION,
    // v0 历史素材没有规则；只有已是 v1 的数据才保留规则
    rules:
      raw.rule_schema_version === TERRAIN_RULE_SCHEMA_VERSION && Array.isArray(raw.rules)
        ? (raw.rules as TerrainRule[])
        : [],
  };
}

/** 出发地形在失活判定中的身份：内置地形用 builtin，自定义地形用 like */
export interface InactivityDeparture {
  /** 出发地块实际是内置地形时填写；自定义地形为 null */
  builtin: BuiltinTerrainKind | null;
  /** 出发地块的失活等同设置；无则 null */
  like: BuiltinTerrainKind | null;
}

/**
 * 失活 T 判定：required 为目标地块的 enter/contact 值。
 * - required = null → 不触发；
 * - required = 'any' → 任意出发地形都触发（即使出发地块 like=null）；
 * - required = 基础地形 → 出发地块的实际内置地形或 like 命中才触发。
 */
export function matchesInactivityFrom(
  required: TerrainInactivityKind | null,
  departure: InactivityDeparture,
): boolean {
  if (required === null) return false;
  if (required === 'any') return true;
  return departure.builtin === required || departure.like === required;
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
