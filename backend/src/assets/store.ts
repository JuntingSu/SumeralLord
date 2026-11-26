// 素材库存储：素材主体 + 版本 + 订阅 + 地图引用计数。
//
// 素材库存储：地形素材 + 触发器组合素材；共用版本/订阅/地图引用模型。
// 文件布局：<dir>/<assetId>/v<version>.png、v<version>_preview.png；
// @fastify/static 已把 /static/** 映射到 staticRoot，因此 URL 为 /static/assets/<assetId>/<file>。
import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { and, desc, eq, sql, type SQL } from 'drizzle-orm';
import {
  validateTerrainDraft,
  normalizeTerrainLogic,
  validateTriggerComboDraft,
  validateTriggerComboLogic,
  normalizeTriggerComboLogic,
  normalizeTriggerAssetLogic,
  normalizeTriggerMacroLogic,
  validateTriggerMacroLogic,
  isTriggerMacroLogic,
  triggerComboPublishError,
  isValidAssetId,
  isValidTerrainAssetId,
} from '@dl/shared';
import type {
  AssetBatchResult,
  AssetDetail,
  AssetKind,
  AssetListResult,
  AssetMeta,
  AssetRefKey,
  AssetScope,
  AssetSort,
  AssetVersionMeta,
  CommunityWorkItem,
  CommunityWorkListResult,
  ErrorCode,
  TerrainAssetInput,
  TerrainLogic,
  TerrainRef,
  TriggerComboAssetInput,
  TriggerComboLogic,
  TriggerAssetLogic,
  TerrainResolveMissing,
  TerrainResolveResult,
  TerrainRuntimeDef,
  WorkshopFilter,
  WorkshopSort,
} from '@dl/shared';
import type { Db } from '../db/client.js';
import { assetMapRefs, assetSubscriptions, assetVersions, assets, userMaps, users } from '../db/schema.js';
import type { AssetRow, AssetSubscriptionRow, AssetVersionRow } from '../db/schema.js';
import { decodePngDataUrlSized } from '../skin.js';

const ASSET_PNG_WIDTH = 192;
const ASSET_PNG_HEIGHT = 216;
const COMBO_PREVIEW_WIDTH = 480;
const COMBO_PREVIEW_HEIGHT = 360;
const COMBO_DEFAULT_ICON_URL = '/static/combo-default.svg';
const MAX_PAGE_SIZE = 60;
const DEFAULT_PAGE_SIZE = 12;

export class AssetError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'AssetError';
  }
}

export interface AssetStoreOptions {
  db: Db;
  dir: string;
}

export interface AssetListOptions {
  search?: string;
  kind?: AssetKind | 'all';
  sort?: AssetSort;
  page?: number;
  pageSize?: number;
}

export interface WorkshopListOptions {
  type?: WorkshopFilter;
  search?: string;
  sort?: WorkshopSort;
  page?: number;
  pageSize?: number;
}

interface ParsedInput {
  id?: string;
  name: string;
  tags: string[];
  logic: TerrainLogic;
  texture?: string | null;
  preview?: string | null;
}

interface ParsedComboInput {
  name: string;
  tags: string[];
  logic: TriggerAssetLogic;
  preview?: string | null;
}

interface MetaRow {
  id: string;
  kind: string;
  owner_id: number;
  author: string;
  version: number;
  name: string;
  tags: string;
  published: number;
  updated_at: number;
  texture_file: string | null;
  preview_file: string | null;
  latest_published: number | null;
  ref_count: number;
  subscribed: number;
  subscribed_version: number | null;
  logic: string;
}

interface WorkshopRow {
  item_type: 'asset' | 'map';
  id: string;
  title: string;
  author: string;
  tags: string;
  updated_at: number;
  heat: number;
  owner_id: number;
  asset_kind: string | null;
  version: number | null;
  published: number | null;
  latest_published: number | null;
  subscribed: number | null;
  subscribed_version: number | null;
  texture_file: string | null;
  preview_file: string | null;
  description: string | null;
  player_num: number | null;
  map_row: number | null;
  map_column: number | null;
  has_triggers: number | null;
  likes: number | null;
}

function clampPageOptions(opts: { page?: number; pageSize?: number }): {
  page: number;
  pageSize: number;
} {
  const page = Number.isFinite(opts.page) ? Math.max(1, Math.floor(opts.page!)) : 1;
  const pageSize = Number.isFinite(opts.pageSize)
    ? Math.min(MAX_PAGE_SIZE, Math.max(1, Math.floor(opts.pageSize!)))
    : DEFAULT_PAGE_SIZE;
  return { page, pageSize };
}

function parseTags(raw: string): string[] {
  try {
    const value = JSON.parse(raw) as unknown;
    if (!Array.isArray(value)) return [];
    return value.filter((v): v is string => typeof v === 'string');
  } catch {
    return [];
  }
}

function parseLogic(raw: string): TerrainLogic | null {
  try {
    // 只接受当前地形规则版本；旧版规则返回 null，由调用方给出“需重新创建”的原因
    return normalizeTerrainLogic(JSON.parse(raw));
  } catch {
    return null;
  }
}

function parseInput(raw: unknown): ParsedInput {
  const error = validateTerrainDraft(raw);
  if (error) throw new AssetError(400, 'INVALID_PARAMS', error);
  const input = raw as TerrainAssetInput;
  for (const [key, value] of [
    ['texture', input.texture],
    ['preview', input.preview],
  ] as const) {
    if (value !== undefined && value !== null && typeof value !== 'string') {
      throw new AssetError(400, 'INVALID_PARAMS', `${key} 必须是 base64 data URL、null 或省略`);
    }
  }
  if (input.id !== undefined && !isValidTerrainAssetId(input.id)) {
    throw new AssetError(400, 'INVALID_PARAMS', '地形 id 必须以 terrain_ 开头，总长不超过 32');
  }
  return {
    id: input.id,
    name: input.name.trim(),
    tags: input.tags.map((t) => t.trim()),
    logic: input.logic,
    texture: input.texture,
    preview: input.preview,
  };
}

function parseComboInput(raw: unknown): ParsedComboInput {
  const error = validateTriggerComboDraft(raw);
  if (error) throw new AssetError(400, 'INVALID_PARAMS', error);
  const input = raw as TriggerComboAssetInput;
  if (
    input.preview !== undefined &&
    input.preview !== null &&
    typeof input.preview !== 'string'
  ) {
    throw new AssetError(400, 'INVALID_PARAMS', 'preview 必须是 base64 data URL、null 或省略');
  }
  const normalized = normalizeTriggerAssetLogic(input.logic);
  if (!normalized) throw new AssetError(400, 'INVALID_PARAMS', '触发器组合逻辑数据损坏');
  return {
    name: input.name.trim(),
    tags: (input.tags ?? []).map((t) => t.trim()),
    logic: normalized,
    preview: input.preview,
  };
}

/** 按素材 kind 解析版本逻辑，避免 combo JSON 被地形规范化误读 */
function parseAssetLogic(
  kind: string,
  raw: string,
): TerrainLogic | TriggerAssetLogic | null {
  if (kind !== 'trigger_combo') return parseLogic(raw);
  try {
    const parsed: unknown = JSON.parse(raw);
    if (isTriggerMacroLogic(parsed)) {
      const normalized = normalizeTriggerMacroLogic(parsed);
      return normalized && !validateTriggerMacroLogic(normalized) ? normalized : null;
    }
    const normalized = normalizeTriggerComboLogic(parsed);
    if (!normalized || validateTriggerComboLogic(normalized)) return null;
    return normalized;
  } catch {
    return null;
  }
}

function orderFor(sort: AssetSort | undefined): SQL {
  switch (sort) {
    case 'oldest':
      return sql`v.updated_at ASC, a.id ASC`;
    case 'name_asc':
      return sql`v.name COLLATE NOCASE ASC, a.id ASC`;
    case 'name_desc':
      return sql`v.name COLLATE NOCASE DESC, a.id ASC`;
    case 'references':
      return sql`ref_count DESC, v.updated_at DESC, a.id ASC`;
    case 'recent':
    default:
      return sql`v.updated_at DESC, a.id ASC`;
  }
}

function workshopOrderFor(sort: WorkshopSort | undefined): SQL {
  switch (sort) {
    case 'oldest':
      return sql`updated_at ASC, item_type ASC, id ASC`;
    case 'title_asc':
      return sql`title COLLATE NOCASE ASC, id ASC`;
    case 'title_desc':
      return sql`title COLLATE NOCASE DESC, id ASC`;
    case 'heat':
      return sql`heat DESC, updated_at DESC, item_type ASC, id ASC`;
    case 'recent':
    default:
      return sql`updated_at DESC, item_type ASC, id ASC`;
  }
}

export class AssetStore {
  readonly dir: string;
  private readonly db: Db;

  constructor(opts: AssetStoreOptions) {
    this.db = opts.db;
    this.dir = opts.dir;
    mkdirSync(this.dir, { recursive: true });
  }

  // ---------- 公开操作 ----------

  createTerrain(userId: number, username: string, raw: unknown): AssetDetail {
    const input = parseInput(raw);
    const id = input.id ?? this.newId('terrain');
    if (!isValidTerrainAssetId(id)) {
      throw new AssetError(400, 'INVALID_PARAMS', '地形 id 必须以 terrain_ 开头，总长不超过 32');
    }
    if (this.assetRow(id)) {
      throw new AssetError(409, 'INVALID_PARAMS', '地形 id 已存在');
    }
    const now = Date.now();
    let textureFile: string | null = null;
    let previewFile: string | null = null;
    try {
      textureFile = input.texture ? this.writePng(id, 1, false, input.texture) : null;
      previewFile = input.preview ? this.writePng(id, 1, true, input.preview) : null;
      this.db.transaction((tx) => {
        tx.insert(assets)
          .values({ id, ownerId: userId, kind: 'terrain', author: username, createdAt: now })
          .run();
        tx.insert(assetVersions)
          .values({
            assetId: id,
            version: 1,
            name: input.name,
            tags: JSON.stringify(input.tags),
            logic: JSON.stringify(input.logic),
            textureFile,
            previewFile,
            published: 0,
            updatedAt: now,
          })
          .run();
      });
    } catch (err) {
      this.removeAssetDir(id);
      throw err;
    }
    return this.detail(id, userId)!;
  }

  createCombo(userId: number, username: string, raw: unknown): AssetDetail {
    const input = parseComboInput(raw);
    const id = this.newId('c');
    const now = Date.now();
    let previewFile: string | null = null;
    try {
      previewFile = input.preview ? this.writeComboPreview(id, 1, input.preview) : null;
      this.db.transaction((tx) => {
        tx.insert(assets)
          .values({ id, ownerId: userId, kind: 'trigger_combo', author: username, createdAt: now })
          .run();
        tx.insert(assetVersions)
          .values({
            assetId: id,
            version: 1,
            name: input.name,
            tags: JSON.stringify(input.tags),
            logic: JSON.stringify(input.logic),
            textureFile: null,
            previewFile,
            published: 0,
            updatedAt: now,
          })
          .run();
      });
    } catch (err) {
      this.removeAssetDir(id);
      throw err;
    }
    return this.detail(id, userId)!;
  }

  createComboVersion(userId: number, id: string, raw: unknown): AssetDetail {
    const asset = this.requireOwned(userId, id);
    if (asset.kind !== 'trigger_combo') {
      throw new AssetError(400, 'INVALID_PARAMS', '该素材不是触发器组合');
    }
    const current = this.currentVersionRow(id);
    if (!current) throw new AssetError(404, 'ASSET_NOT_FOUND', '素材不存在');
    const input = parseComboInput(raw);
    const version = current.version + 1;
    const createdFiles: Array<string | null> = [];
    let previewFile: string | null;
    try {
      if (input.preview === undefined) {
        previewFile = current.previewFile
          ? this.copyPng(id, current.previewFile, version, true)
          : null;
      } else if (input.preview === null) {
        previewFile = null;
      } else {
        previewFile = this.writeComboPreview(id, version, input.preview);
      }
      createdFiles.push(previewFile);
      this.db
        .insert(assetVersions)
        .values({
          assetId: id,
          version,
          name: input.name,
          tags: JSON.stringify(input.tags),
          logic: JSON.stringify(input.logic),
          textureFile: null,
          previewFile,
          published: 0,
          updatedAt: Date.now(),
        })
        .run();
    } catch (err) {
      this.removeFiles(id, createdFiles);
      throw err;
    }
    return this.detail(id, userId)!;
  }

  createVersion(userId: number, id: string, raw: unknown): AssetDetail {
    const asset = this.requireOwned(userId, id);
    if (asset.kind === 'trigger_combo') return this.createComboVersion(userId, id, raw);
    const current = this.currentVersionRow(id);
    if (!current) throw new AssetError(404, 'ASSET_NOT_FOUND', '素材不存在');
    const input = parseInput(raw);
    const version = current.version + 1;

    const createdFiles: Array<string | null> = [];
    let textureFile: string | null;
    let previewFile: string | null;
    try {
      if (input.texture === undefined) {
        textureFile = current.textureFile
          ? this.copyPng(id, current.textureFile, version, false)
          : null;
      } else if (input.texture === null) {
        textureFile = null;
      } else {
        textureFile = this.writePng(id, version, false, input.texture);
      }
      createdFiles.push(textureFile);

      const textureChanged = input.texture !== undefined;
      if (input.preview === undefined) {
        // 贴图未改则沿用旧预览；换了贴图则让新版本用新贴图缩放（不继承旧预览）
        previewFile =
          !textureChanged && current.previewFile
            ? this.copyPng(id, current.previewFile, version, true)
            : null;
      } else if (input.preview === null) {
        previewFile = null;
      } else {
        previewFile = this.writePng(id, version, true, input.preview);
      }
      createdFiles.push(previewFile);

      this.db
        .insert(assetVersions)
        .values({
          assetId: asset.id,
          version,
          name: input.name,
          tags: JSON.stringify(input.tags),
          logic: JSON.stringify(input.logic),
          textureFile,
          previewFile,
          published: 0,
          updatedAt: Date.now(),
        })
        .run();
    } catch (err) {
      this.removeFiles(id, createdFiles);
      throw err;
    }
    return this.detail(id, userId)!;
  }

  /** 修改未发布地形素材的 id；发布后锁定。 */
  rename(userId: number, id: string, rawNewId: unknown): AssetDetail {
    const asset = this.requireOwned(userId, id);
    if (asset.kind !== 'terrain') {
      throw new AssetError(400, 'INVALID_PARAMS', '只有地形素材可以修改 id');
    }
    const newId = typeof rawNewId === 'string' ? rawNewId.trim() : '';
    if (!isValidTerrainAssetId(newId)) {
      throw new AssetError(400, 'INVALID_PARAMS', '地形 id 必须以 terrain_ 开头，总长不超过 32');
    }
    if (newId === id) return this.detail(id, userId)!;
    if (this.assetRow(newId)) throw new AssetError(409, 'INVALID_PARAMS', '地形 id 已存在');
    const current = this.currentVersionRow(id);
    if (!current) throw new AssetError(404, 'ASSET_NOT_FOUND', '素材不存在');
    if (current.published || this.latestPublishedVersion(id) !== null) {
      throw new AssetError(409, 'INVALID_PARAMS', '地形已发布，不能修改 id');
    }
    const referenced = this.db
      .select({ mapId: assetMapRefs.mapId })
      .from(assetMapRefs)
      .where(eq(assetMapRefs.assetId, id))
      .all();
    if (referenced.length > 0) {
      throw new AssetError(409, 'INVALID_PARAMS', '地形已被地图引用，不能修改 id');
    }
    const oldDir = this.assetDir(id);
    const newDir = this.assetDir(newId);
    if (existsSync(newDir)) throw new AssetError(409, 'INVALID_PARAMS', '地形 id 已存在');
    let moved = false;
    try {
      if (existsSync(oldDir)) {
        renameSync(oldDir, newDir);
        moved = true;
      }
      this.db.transaction((tx) => {
        tx.update(assets).set({ id: newId }).where(eq(assets.id, id)).run();
        tx.update(assetVersions).set({ assetId: newId }).where(eq(assetVersions.assetId, id)).run();
        tx.update(assetSubscriptions).set({ assetId: newId }).where(eq(assetSubscriptions.assetId, id)).run();
        tx.update(assetMapRefs).set({ assetId: newId }).where(eq(assetMapRefs.assetId, id)).run();
      });
    } catch (err) {
      if (moved && existsSync(newDir) && !existsSync(oldDir)) {
        try { renameSync(newDir, oldDir); } catch { /* 保留原始错误 */ }
      }
      throw err;
    }
    return this.detail(newId, userId)!;
  }

  publish(userId: number, id: string): AssetDetail {
    const asset = this.requireOwned(userId, id);
    const current = this.currentVersionRow(id);
    if (!current) throw new AssetError(404, 'ASSET_NOT_FOUND', '素材不存在');
    if (asset.kind === 'trigger_combo') {
      const logic = parseAssetLogic('trigger_combo', current.logic);
      const error = logic
        ? triggerComboPublishError(logic)
        : '触发器组合逻辑数据损坏';
      if (error) throw new AssetError(400, 'INVALID_PARAMS', error);
    } else if (!current.textureFile) {
      throw new AssetError(400, 'INVALID_PARAMS', '发布前请先上传地形贴图');
    }
    this.db
      .update(assetVersions)
      .set({ published: 1 })
      .where(and(eq(assetVersions.assetId, id), eq(assetVersions.version, current.version)))
      .run();
    return this.detail(id, userId)!;
  }

  unpublish(userId: number, id: string): AssetDetail {
    this.requireOwned(userId, id);
    const current = this.currentVersionRow(id);
    if (!current) throw new AssetError(404, 'ASSET_NOT_FOUND', '素材不存在');
    if (current.published && this.isVersionReferenced(id, current.version)) {
      throw new AssetError(
        409,
        'INVALID_PARAMS',
        '当前版本已被已发布地图引用，不能取消发布；请先移除地图引用',
      );
    }
    this.db
      .update(assetVersions)
      .set({ published: 0 })
      .where(and(eq(assetVersions.assetId, id), eq(assetVersions.version, current.version)))
      .run();
    return this.detail(id, userId)!;
  }

  subscribe(userId: number, id: string, version?: number): AssetDetail {
    const asset = this.assetRow(id);
    if (!asset) throw new AssetError(404, 'ASSET_NOT_FOUND', '素材不存在');
    if (asset.ownerId === userId) {
      throw new AssetError(403, 'FORBIDDEN', '不能订阅自己的素材');
    }
    let target: AssetVersionRow | undefined;
    if (version !== undefined) {
      if (!Number.isInteger(version) || version < 1) {
        throw new AssetError(400, 'INVALID_PARAMS', '版本号非法');
      }
      target = this.versionRow(id, version);
      if (!target || !target.published) {
        throw new AssetError(409, 'ASSET_NOT_PUBLISHED', '该版本未发布，不能订阅');
      }
    } else {
      const latest = this.latestPublishedVersion(id);
      if (latest === null) throw new AssetError(409, 'ASSET_NOT_PUBLISHED', '素材尚未发布');
      target = this.versionRow(id, latest);
    }
    if (!target) throw new AssetError(409, 'ASSET_NOT_PUBLISHED', '素材尚未发布');
    const now = Date.now();
    this.db
      .insert(assetSubscriptions)
      .values({ userId, assetId: id, version: target.version, createdAt: now, updatedAt: now })
      .onConflictDoUpdate({
        target: [assetSubscriptions.userId, assetSubscriptions.assetId],
        set: { version: target.version, updatedAt: now },
      })
      .run();
    return this.detail(id, userId)!;
  }

  unsubscribe(userId: number, id: string): AssetDetail {
    this.assetRowOrThrow(id);
    this.db
      .delete(assetSubscriptions)
      .where(and(eq(assetSubscriptions.userId, userId), eq(assetSubscriptions.assetId, id)))
      .run();
    return this.detail(id, userId)!;
  }

  // ---------- 查询 ----------

  list(scope: AssetScope, userId: number | undefined, opts: AssetListOptions = {}): AssetListResult {
    if ((scope === 'mine' || scope === 'subscribed') && userId === undefined) {
      throw new AssetError(401, 'AUTH_FAILED', '未登录或凭证已过期');
    }
    const { page, pageSize } = clampPageOptions(opts);
    const subscriberId = userId ?? -1;
    const where: SQL[] = [];
    if (scope === 'mine') where.push(sql`a.owner_id = ${userId}`);
    if (scope === 'subscribed') where.push(sql`s.user_id = ${userId}`);
    if (opts.kind && opts.kind !== 'all') where.push(sql`a.kind = ${opts.kind}`);
    // 旧 combo 资产（logic schema v1）只读保留，不再出现在列表与使用侧
    where.push(
      sql`(a.kind <> 'trigger_combo' OR instr(v.logic, '"schema_version":2') > 0 OR instr(v.logic, '"schema_version": 2') > 0)`,
    );
    const search = (opts.search ?? '').trim();
    if (search) {
      const pattern = `%${search}%`;
      where.push(sql`(v.name LIKE ${pattern} OR v.tags LIKE ${pattern})`);
    }
    const whereSql = where.length ? sql.join(where, sql` AND `) : sql`1=1`;

    const base = sql`
      WITH current AS (
        SELECT asset_id, MAX(version) AS version FROM asset_versions GROUP BY asset_id
      ),
      latest_pub AS (
        SELECT asset_id, MAX(version) AS version
        FROM asset_versions WHERE published = 1 GROUP BY asset_id
      )
    `;

    let fromSql: SQL;
    if (scope === 'mine') {
      fromSql = sql`
        assets a
        LEFT JOIN users u ON u.id = a.owner_id
        JOIN current c ON c.asset_id = a.id
        JOIN asset_versions v ON v.asset_id = a.id AND v.version = c.version
        LEFT JOIN latest_pub lp ON lp.asset_id = a.id
      `;
    } else if (scope === 'subscribed') {
      fromSql = sql`
        assets a
        LEFT JOIN users u ON u.id = a.owner_id
        JOIN asset_subscriptions s ON s.asset_id = a.id AND s.user_id = ${userId}
        JOIN asset_versions v ON v.asset_id = a.id AND v.version = s.version
        LEFT JOIN latest_pub lp ON lp.asset_id = a.id
      `;
    } else {
      fromSql = sql`
        assets a
        LEFT JOIN users u ON u.id = a.owner_id
        JOIN latest_pub lp ON lp.asset_id = a.id
        JOIN asset_versions v ON v.asset_id = a.id AND v.version = lp.version
      `;
    }

    const rows = this.db.all<MetaRow>(sql`
      ${base}
      SELECT
        a.id AS id,
        a.kind AS kind,
        a.owner_id AS owner_id,
        COALESCE(u.username, a.author) AS author,
        v.version AS version,
        v.name AS name,
        v.tags AS tags,
        v.published AS published,
        v.updated_at AS updated_at,
        v.texture_file AS texture_file,
        v.preview_file AS preview_file,
        lp.version AS latest_published,
        (SELECT COUNT(*) FROM asset_map_refs r
          JOIN user_maps m ON m.id = r.map_id
          WHERE r.asset_id = a.id AND m.published = 1) AS ref_count,
        EXISTS(SELECT 1 FROM asset_subscriptions sb
          WHERE sb.asset_id = a.id AND sb.user_id = ${subscriberId}) AS subscribed,
        (SELECT sb.version FROM asset_subscriptions sb
          WHERE sb.asset_id = a.id AND sb.user_id = ${subscriberId}) AS subscribed_version,
        v.logic AS logic
      FROM ${fromSql}
      WHERE ${whereSql}
      ORDER BY ${orderFor(opts.sort)}
      LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}
    `);

    const countRow = this.db.get<{ n: number }>(sql`
      ${base}
      SELECT COUNT(*) AS n FROM ${fromSql} WHERE ${whereSql}
    `);

    return {
      assetList: rows.map((row) => this.metaFromRow(row)),
      total: countRow?.n ?? 0,
      page,
      pageSize,
    };
  }

  /** 创意工坊：社区地形 / 触发器组合 / 地图统一列表 */
  listWorks(userId: number, opts: WorkshopListOptions = {}): CommunityWorkListResult {
    const { page, pageSize } = clampPageOptions(opts);
    const type = opts.type ?? 'all';
    const search = (opts.search ?? '').trim();
    const pattern = `%${search}%`;

    const assetWhere: SQL[] = [
      sql`a.kind IN ('terrain', 'trigger_combo')`,
      // 旧 combo 资产（logic schema v1）只读保留，不在创意工坊列出
      sql`(a.kind <> 'trigger_combo' OR instr(v.logic, '"schema_version":2') > 0 OR instr(v.logic, '"schema_version": 2') > 0)`,
    ];
    const mapWhere: SQL[] = [sql`m.published = 1`];
    if (type === 'terrain' || type === 'trigger_combo') {
      assetWhere.push(sql`a.kind = ${type}`);
      mapWhere.push(sql`0 = 1`);
    } else if (type === 'map') {
      assetWhere.push(sql`0 = 1`);
    }
    if (search) {
      assetWhere.push(
        sql`(v.name LIKE ${pattern} OR v.tags LIKE ${pattern} OR COALESCE(u.username, a.author) LIKE ${pattern})`,
      );
      mapWhere.push(
        sql`(m.title LIKE ${pattern} OR m.tags LIKE ${pattern} OR m.author LIKE ${pattern})`,
      );
    }

    const base = sql`
      WITH latest_pub AS (
        SELECT asset_id, MAX(version) AS version
        FROM asset_versions WHERE published = 1 GROUP BY asset_id
      )
    `;

    const assetSelect = sql`
      SELECT
        'asset' AS item_type,
        a.id AS id,
        v.name AS title,
        COALESCE(u.username, a.author) AS author,
        v.tags AS tags,
        v.updated_at AS updated_at,
        (SELECT COUNT(*) FROM asset_map_refs r
          JOIN user_maps rm ON rm.id = r.map_id
          WHERE r.asset_id = a.id AND rm.published = 1) AS heat,
        a.owner_id AS owner_id,
        a.kind AS asset_kind,
        v.version AS version,
        v.published AS published,
        lp.version AS latest_published,
        EXISTS(SELECT 1 FROM asset_subscriptions sb
          WHERE sb.asset_id = a.id AND sb.user_id = ${userId}) AS subscribed,
        (SELECT sb.version FROM asset_subscriptions sb
          WHERE sb.asset_id = a.id AND sb.user_id = ${userId}) AS subscribed_version,
        v.texture_file AS texture_file,
        v.preview_file AS preview_file,
        NULL AS description,
        NULL AS player_num,
        NULL AS map_row,
        NULL AS map_column,
        NULL AS has_triggers,
        NULL AS likes
      FROM assets a
      LEFT JOIN users u ON u.id = a.owner_id
      JOIN latest_pub lp ON lp.asset_id = a.id
      JOIN asset_versions v ON v.asset_id = a.id AND v.version = lp.version
      WHERE ${sql.join(assetWhere, sql` AND `)}
    `;

    const mapSelect = sql`
      SELECT
        'map' AS item_type,
        m.id AS id,
        m.title AS title,
        m.author AS author,
        m.tags AS tags,
        m.updated_at AS updated_at,
        m.likes AS heat,
        m.user_id AS owner_id,
        NULL AS asset_kind,
        NULL AS version,
        1 AS published,
        NULL AS latest_published,
        NULL AS subscribed,
        NULL AS subscribed_version,
        NULL AS texture_file,
        NULL AS preview_file,
        m.description AS description,
        m.player_num AS player_num,
        m.row AS map_row,
        m.column AS map_column,
        m.has_triggers AS has_triggers,
        m.likes AS likes
      FROM user_maps m
      WHERE ${sql.join(mapWhere, sql` AND `)}
    `;

    const union = sql`${assetSelect} UNION ALL ${mapSelect}`;
    const rows = this.db.all<WorkshopRow>(sql`
      ${base}
      SELECT * FROM (${union})
      ORDER BY ${workshopOrderFor(opts.sort)}
      LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}
    `);
    const countRow = this.db.get<{ n: number }>(sql`
      ${base}
      SELECT COUNT(*) AS n FROM (${union})
    `);

    return {
      workList: rows.map((row) => this.workFromRow(row)),
      total: countRow?.n ?? 0,
      page,
      pageSize,
    };
  }

  private workFromRow(row: WorkshopRow): CommunityWorkItem {
    if (row.item_type === 'map') {
      return {
        type: 'map',
        id: row.id,
        title: row.title,
        author: row.author,
        tags: parseTags(row.tags),
        updatedAt: row.updated_at,
        heat: row.heat,
        likes: row.likes ?? row.heat,
        description: row.description ?? '',
        playerNum: row.player_num ?? 0,
        row: row.map_row ?? 0,
        column: row.map_column ?? 0,
        hasTriggers: !!row.has_triggers,
      };
    }
    const subscribedVersion = row.subscribed_version ?? null;
    return {
      type: row.asset_kind === 'trigger_combo' ? 'trigger_combo' : 'terrain',
      id: row.id,
      title: row.title,
      author: this.usernameOf(row.owner_id) ?? row.author,
      tags: parseTags(row.tags),
      updatedAt: row.updated_at,
      heat: row.heat,
      ownerId: row.owner_id,
      version: row.version ?? 1,
      published: !!row.published,
      latestPublishedVersion: row.latest_published,
      referenceCount: row.heat,
      subscribed: !!row.subscribed,
      subscribedVersion,
      hasNewerVersion:
        !!row.subscribed &&
        row.latest_published !== null &&
        subscribedVersion !== null &&
        row.latest_published > subscribedVersion,
      iconUrl: this.fileUrl(row.id, row.texture_file),
      previewUrl: this.fileUrl(row.id, row.preview_file),
    };
  }

  /** 详情：owner 看当前版本（含未发布）；其他人只看最新已发布版本 */
  detail(id: string, userId: number | undefined): AssetDetail | null {
    const asset = this.assetRow(id);
    if (!asset) return null;
    const isOwner = userId !== undefined && asset.ownerId === userId;
    const current = this.currentVersionRow(id);
    const latestPublished = this.latestPublishedVersion(id);
    let display: AssetVersionRow | undefined;
    if (isOwner) display = current;
    else if (latestPublished !== null) display = this.versionRow(id, latestPublished);
    if (!display) return null;

    const subscription = userId !== undefined ? this.subscriptionRow(userId, id) : undefined;
    const allVersions = this.db
      .select()
      .from(assetVersions)
      .where(eq(assetVersions.assetId, id))
      .orderBy(desc(assetVersions.version))
      .all();
    const visibleVersions = isOwner ? allVersions : allVersions.filter((v) => !!v.published);

    const meta = this.buildMeta(
      asset,
      display,
      latestPublished,
      subscription,
      this.refCount(id),
    );
    return {
      ...meta,
      logic: parseAssetLogic(asset.kind, display.logic),
      versions: visibleVersions.map((v) => this.versionMeta(id, v, asset.kind)),
    };
  }

  /** 按精确版本取详情：owner 可看未发布版本，其他人只能看已发布版本 */
  versionDetail(id: string, version: number, userId: number | undefined): AssetDetail | null {
    const asset = this.assetRow(id);
    if (!asset) return null;
    const display = this.versionRow(id, version);
    if (!display) return null;
    const isOwner = userId !== undefined && asset.ownerId === userId;
    if (!isOwner && !display.published) return null;
    const latestPublished = this.latestPublishedVersion(id);
    const subscription = userId !== undefined ? this.subscriptionRow(userId, id) : undefined;
    const allVersions = this.db
      .select()
      .from(assetVersions)
      .where(eq(assetVersions.assetId, id))
      .orderBy(desc(assetVersions.version))
      .all();
    const visibleVersions = isOwner ? allVersions : allVersions.filter((v) => !!v.published);
    const meta = this.buildMeta(
      asset,
      display,
      latestPublished,
      subscription,
      this.refCount(id),
    );
    return {
      ...meta,
      logic: parseAssetLogic(asset.kind, display.logic),
      versions: visibleVersions.map((v) => this.versionMeta(id, v, asset.kind)),
    };
  }

  /** 批量查询素材元数据；不可见/不存在的项在 items 中为 null，并列入 missing */
  batchMeta(keys: readonly AssetRefKey[], userId: number | undefined): AssetBatchResult {
    const items: Array<AssetMeta | null> = [];
    const missing: AssetRefKey[] = [];
    for (const key of keys) {
      const asset = this.assetRow(key.id);
      const version = asset ? this.versionRow(key.id, key.version) : undefined;
      const isOwner = asset !== undefined && userId !== undefined && asset.ownerId === userId;
      if (!asset || !version || (!version.published && !isOwner)) {
        items.push(null);
        missing.push({ id: key.id, version: key.version });
        continue;
      }
      const latestPublished = this.latestPublishedVersion(key.id);
      const subscription = userId !== undefined ? this.subscriptionRow(userId, key.id) : undefined;
      items.push(
        this.buildMeta(asset, version, latestPublished, subscription, this.refCount(key.id)),
      );
    }
    return { items, missing };
  }

  /**
   * 把地图 terrain_refs 解析成运行时地形定义。
   * 默认只接受已发布版本；allowUnpublishedOwner=true 供本地 PVE 测试读取自己的草稿。
   */
  resolveTerrainRefs(
    refs: readonly TerrainRef[],
    userId: number | undefined,
    opts: { allowUnpublishedOwner?: boolean } = {},
  ): TerrainResolveResult {
    const defs: TerrainRuntimeDef[] = [];
    const missing: TerrainResolveMissing[] = [];
    const sorted = [...refs].sort((a, b) => a.slot - b.slot);
    for (const ref of sorted) {
      const asset = this.assetRow(ref.asset_id);
      const version = asset ? this.versionRow(ref.asset_id, ref.version) : undefined;
      if (!asset || !version) {
        missing.push({
          id: ref.asset_id,
          version: ref.version,
          slot: ref.slot,
          reason: 'missing',
        });
        continue;
      }
      const isOwner = userId !== undefined && asset.ownerId === userId;
      if (!version.published && !(opts.allowUnpublishedOwner && isOwner)) {
        missing.push({
          id: ref.asset_id,
          version: ref.version,
          slot: ref.slot,
          reason: 'unpublished',
        });
        continue;
      }
      if (asset.kind !== 'terrain') {
        missing.push({
          id: ref.asset_id,
          version: ref.version,
          slot: ref.slot,
          reason: 'not_terrain',
        });
        continue;
      }
      const logic = parseLogic(version.logic);
      if (!logic) {
        missing.push({
          id: ref.asset_id,
          version: ref.version,
          slot: ref.slot,
          reason: 'outdated',
        });
        continue;
      }
      defs.push({
        slot: ref.slot,
        asset_id: asset.id,
        version: version.version,
        name: version.name,
        author: asset.author,
        logic,
        textureUrl: this.fileUrl(asset.id, version.textureFile),
        previewUrl: this.fileUrl(asset.id, version.previewFile),
      });
    }
    return { defs, missing };
  }

  /** 地图发布前校验：所有引用版本必须已发布 */
  unpublishedRefs(refs: readonly TerrainRef[]): TerrainRef[] {
    const missing: TerrainRef[] = [];
    for (const ref of refs) {
      const version = this.versionRow(ref.asset_id, ref.version);
      if (!version || !version.published) missing.push(ref);
    }
    return missing;
  }

  /** 该素材版本是否被任一已发布地图引用（用于保护 unpublish） */
  isVersionReferenced(assetId: string, version: number): boolean {
    const row = this.db.get<{ n: number }>(sql`
      SELECT COUNT(*) AS n
      FROM asset_map_refs r
      JOIN user_maps m ON m.id = r.map_id
      WHERE r.asset_id = ${assetId} AND r.version = ${version} AND m.published = 1
    `);
    return (row?.n ?? 0) > 0;
  }

  /** 同步地图引用表：先删旧行，再按 refs 插入 */
  syncMapRefs(mapId: string, refs: readonly TerrainRef[] | undefined): void {
    this.db.transaction((tx) => {
      tx.delete(assetMapRefs).where(eq(assetMapRefs.mapId, mapId)).run();
      for (const ref of refs ?? []) {
        tx.insert(assetMapRefs)
          .values({ mapId, slot: ref.slot, assetId: ref.asset_id, version: ref.version })
          .run();
      }
    });
  }

  // ---------- 内部 ----------

  /** 作者动态跟随用户名；用户不存在时回退到创建时快照。 */
  private usernameOf(userId: number): string | null {
    const row = this.db
      .select({ username: users.username })
      .from(users)
      .where(eq(users.id, userId))
      .get();
    return row?.username ?? null;
  }

  private newId(prefix = 't'): string {
    for (let i = 0; i < 20; i++) {
      const id = `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 8)}`;
      if (!this.assetRow(id)) return id;
    }
    throw new Error('素材 id 生成失败');
  }

  private assetRow(id: string): AssetRow | undefined {
    if (!isValidAssetId(id)) return undefined;
    return this.db.select().from(assets).where(eq(assets.id, id)).get();
  }

  private assetRowOrThrow(id: string): AssetRow {
    const asset = this.assetRow(id);
    if (!asset) throw new AssetError(404, 'ASSET_NOT_FOUND', '素材不存在');
    return asset;
  }

  private requireOwned(userId: number, id: string): AssetRow {
    const asset = this.assetRowOrThrow(id);
    if (asset.ownerId !== userId) throw new AssetError(403, 'FORBIDDEN', '无权修改该素材');
    return asset;
  }

  private versionRow(assetId: string, version: number): AssetVersionRow | undefined {
    return this.db
      .select()
      .from(assetVersions)
      .where(and(eq(assetVersions.assetId, assetId), eq(assetVersions.version, version)))
      .get();
  }

  private currentVersionRow(assetId: string): AssetVersionRow | undefined {
    const row = this.db
      .select({ version: sql<number>`MAX(version)` })
      .from(assetVersions)
      .where(eq(assetVersions.assetId, assetId))
      .get();
    if (!row?.version) return undefined;
    return this.versionRow(assetId, row.version);
  }

  private latestPublishedVersion(assetId: string): number | null {
    const row = this.db
      .select({ version: sql<number | null>`MAX(version)` })
      .from(assetVersions)
      .where(and(eq(assetVersions.assetId, assetId), eq(assetVersions.published, 1)))
      .get();
    return row?.version ?? null;
  }

  private subscriptionRow(userId: number, assetId: string): AssetSubscriptionRow | undefined {
    return this.db
      .select()
      .from(assetSubscriptions)
      .where(
        and(eq(assetSubscriptions.userId, userId), eq(assetSubscriptions.assetId, assetId)),
      )
      .get();
  }

  private refCount(assetId: string): number {
    const row = this.db.get<{ n: number }>(sql`
      SELECT COUNT(*) AS n
      FROM asset_map_refs r
      JOIN user_maps m ON m.id = r.map_id
      WHERE r.asset_id = ${assetId} AND m.published = 1
    `);
    return row?.n ?? 0;
  }

  /** 仅 trigger_combo 且当前展示版本是合法 v2 宏时填充；v1/非法返回空。 */
  private macroMetaOf(
    raw: string | null | undefined,
  ): Pick<AssetMeta, 'macroKind' | 'macroFamily' | 'macroId' | 'macroLabel'> {
    if (!raw) return {};
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!isTriggerMacroLogic(parsed)) return {};
      const macro = parsed.macro;
      return {
        macroKind: macro.kind,
        ...(macro.kind === 'component' || macro.kind === 'fragment'
          ? { macroFamily: macro.family }
          : {}),
        macroId: macro.id,
        macroLabel: macro.display?.label,
      };
    } catch {
      return {};
    }
  }

  private buildMeta(
    asset: AssetRow,
    version: AssetVersionRow,
    latestPublished: number | null,
    subscription: AssetSubscriptionRow | undefined,
    referenceCount: number,
  ): AssetMeta {
    return {
      id: asset.id,
      kind: asset.kind as AssetKind,
      ownerId: asset.ownerId,
      name: version.name,
      author: this.usernameOf(asset.ownerId) ?? asset.author,
      tags: parseTags(version.tags),
      version: version.version,
      published: !!version.published,
      hasPublished: latestPublished !== null,
      latestPublishedVersion: latestPublished,
      referenceCount,
      subscribed: !!subscription,
      subscribedVersion: subscription?.version ?? null,
      hasNewerVersion:
        !!subscription &&
        latestPublished !== null &&
        latestPublished > subscription.version,
      iconUrl:
        this.fileUrl(asset.id, version.textureFile) ?? this.defaultIconUrl(asset.kind),
      previewUrl:
        this.fileUrl(asset.id, version.previewFile) ?? this.defaultIconUrl(asset.kind),
      updatedAt: version.updatedAt,
      ...this.macroMetaOf(version.logic),
    };
  }

  private metaFromRow(row: MetaRow): AssetMeta {
    const subscribedVersion = row.subscribed_version ?? null;
    return {
      id: row.id,
      kind: row.kind as AssetKind,
      ownerId: row.owner_id,
      name: row.name,
      author: this.usernameOf(row.owner_id) ?? row.author,
      tags: parseTags(row.tags),
      version: row.version,
      published: !!row.published,
      hasPublished: row.latest_published !== null,
      latestPublishedVersion: row.latest_published,
      referenceCount: row.ref_count ?? 0,
      subscribed: !!row.subscribed,
      subscribedVersion,
      hasNewerVersion:
        !!row.subscribed &&
        row.latest_published !== null &&
        subscribedVersion !== null &&
        row.latest_published > subscribedVersion,
      iconUrl: this.fileUrl(row.id, row.texture_file) ?? this.defaultIconUrl(row.kind),
      previewUrl: this.fileUrl(row.id, row.preview_file) ?? this.defaultIconUrl(row.kind),
      updatedAt: row.updated_at,
      ...this.macroMetaOf(row.logic),
    };
  }

  private versionMeta(
    assetId: string,
    row: AssetVersionRow,
    kind: string,
  ): AssetVersionMeta {
    return {
      version: row.version,
      name: row.name,
      tags: parseTags(row.tags),
      published: !!row.published,
      updatedAt: row.updatedAt,
      iconUrl: this.fileUrl(assetId, row.textureFile) ?? this.defaultIconUrl(kind),
      previewUrl: this.fileUrl(assetId, row.previewFile) ?? this.defaultIconUrl(kind),
    };
  }

  private fileUrl(assetId: string, file: string | null): string | null {
    return file ? `/static/assets/${assetId}/${file}` : null;
  }

  private defaultIconUrl(kind: string): string | null {
    return kind === 'trigger_combo' ? COMBO_DEFAULT_ICON_URL : null;
  }

  private assetDir(assetId: string): string {
    if (!isValidAssetId(assetId)) {
      throw new AssetError(400, 'INVALID_PARAMS', '素材 id 非法');
    }
    return path.join(this.dir, assetId);
  }

  private filePath(assetId: string, file: string): string {
    return path.join(this.assetDir(assetId), file);
  }

  private fileName(version: number, preview: boolean): string {
    return `v${version}${preview ? '_preview' : ''}.png`;
  }

  /** 组合附图：固定 480×360（4:3）PNG */
  private writeComboPreview(assetId: string, version: number, dataUrl: string): string {
    const decoded = decodePngDataUrlSized(
      dataUrl,
      COMBO_PREVIEW_WIDTH,
      COMBO_PREVIEW_HEIGHT,
    );
    if (!decoded) {
      throw new AssetError(
        400,
        'INVALID_PARAMS',
        `组合附图必须为 ${COMBO_PREVIEW_WIDTH}×${COMBO_PREVIEW_HEIGHT} 的 PNG（≤2MB）`,
      );
    }
    const file = this.fileName(version, true);
    mkdirSync(this.assetDir(assetId), { recursive: true });
    writeFileSync(this.filePath(assetId, file), decoded.buf);
    return file;
  }

  private writePng(assetId: string, version: number, preview: boolean, dataUrl: string): string {
    const decoded = decodePngDataUrlSized(dataUrl, ASSET_PNG_WIDTH, ASSET_PNG_HEIGHT);
    if (!decoded) {
      throw new AssetError(
        400,
        'INVALID_PARAMS',
        preview
          ? '预览图必须为 192×216 的 PNG（≤2MB）'
          : '地形贴图必须为 192×216 的 PNG（≤2MB）',
      );
    }
    const file = this.fileName(version, preview);
    mkdirSync(this.assetDir(assetId), { recursive: true });
    writeFileSync(this.filePath(assetId, file), decoded.buf);
    return file;
  }

  private copyPng(
    assetId: string,
    fromFile: string,
    version: number,
    preview: boolean,
  ): string | null {
    const src = this.filePath(assetId, fromFile);
    if (!existsSync(src)) return null;
    const file = this.fileName(version, preview);
    mkdirSync(this.assetDir(assetId), { recursive: true });
    copyFileSync(src, this.filePath(assetId, file));
    return file;
  }

  private removeFiles(assetId: string, files: Array<string | null>): void {
    for (const file of files) {
      if (!file) continue;
      try {
        rmSync(this.filePath(assetId, file), { force: true });
      } catch {
        // 清理失败不覆盖原始错误
      }
    }
  }

  private removeAssetDir(assetId: string): void {
    try {
      rmSync(this.assetDir(assetId), { recursive: true, force: true });
    } catch {
      // 清理失败不覆盖原始错误
    }
  }
}
