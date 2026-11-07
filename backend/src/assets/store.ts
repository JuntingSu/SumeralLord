// 素材库存储：素材主体 + 版本 + 订阅 + 地图引用计数。
//
// 本期只创建/管理地形素材（kind='terrain'）；触发器组合只保留数据模型。
// 文件布局：<dir>/<assetId>/v<version>.png、v<version>_preview.png；
// @fastify/static 已把 /static/** 映射到 staticRoot，因此 URL 为 /static/assets/<assetId>/<file>。
import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { and, desc, eq, sql, type SQL } from 'drizzle-orm';
import { validateTerrainDraft, normalizeTerrainLogic } from '@dl/shared';
import type {
  AssetDetail,
  AssetKind,
  AssetListResult,
  AssetMeta,
  AssetScope,
  AssetSort,
  AssetVersionMeta,
  ErrorCode,
  TerrainAssetInput,
  TerrainLogic,
} from '@dl/shared';
import type { Db } from '../db/client.js';
import { assetSubscriptions, assetVersions, assets } from '../db/schema.js';
import type { AssetRow, AssetSubscriptionRow, AssetVersionRow } from '../db/schema.js';
import { decodePngDataUrlSized } from '../skin.js';

const ASSET_ID_RE = /^[a-z]_[a-z0-9]{8}$/;
const ASSET_PNG_WIDTH = 192;
const ASSET_PNG_HEIGHT = 216;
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

interface ParsedInput {
  name: string;
  tags: string[];
  logic: TerrainLogic;
  texture?: string | null;
  preview?: string | null;
}

interface MetaRow {
  id: string;
  kind: string;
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
}

function clampPageOptions(opts: AssetListOptions): { page: number; pageSize: number } {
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
    // 读取时把旧 schema（enter.from 数组 / contact 布尔 / 无 like）升级为当前 schema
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
  return {
    name: input.name.trim(),
    tags: input.tags.map((t) => t.trim()),
    logic: input.logic,
    texture: input.texture,
    preview: input.preview,
  };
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
    const id = this.newId();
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

  createVersion(userId: number, id: string, raw: unknown): AssetDetail {
    const asset = this.requireOwned(userId, id);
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

  publish(userId: number, id: string): AssetDetail {
    const asset = this.requireOwned(userId, id);
    const current = this.currentVersionRow(id);
    if (!current) throw new AssetError(404, 'ASSET_NOT_FOUND', '素材不存在');
    if (asset.kind === 'terrain' && !current.textureFile) {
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
        JOIN current c ON c.asset_id = a.id
        JOIN asset_versions v ON v.asset_id = a.id AND v.version = c.version
        LEFT JOIN latest_pub lp ON lp.asset_id = a.id
      `;
    } else if (scope === 'subscribed') {
      fromSql = sql`
        assets a
        JOIN asset_subscriptions s ON s.asset_id = a.id AND s.user_id = ${userId}
        JOIN asset_versions v ON v.asset_id = a.id AND v.version = s.version
        LEFT JOIN latest_pub lp ON lp.asset_id = a.id
      `;
    } else {
      fromSql = sql`
        assets a
        JOIN latest_pub lp ON lp.asset_id = a.id
        JOIN asset_versions v ON v.asset_id = a.id AND v.version = lp.version
      `;
    }

    const rows = this.db.all<MetaRow>(sql`
      ${base}
      SELECT
        a.id AS id,
        a.kind AS kind,
        a.author AS author,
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
          WHERE sb.asset_id = a.id AND sb.user_id = ${subscriberId}) AS subscribed_version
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
      logic: parseLogic(display.logic),
      versions: visibleVersions.map((v) => this.versionMeta(id, v)),
    };
  }

  // ---------- 内部 ----------

  private newId(): string {
    for (let i = 0; i < 20; i++) {
      const id = `t_${randomUUID().replace(/-/g, '').slice(0, 8)}`;
      if (!this.assetRow(id)) return id;
    }
    throw new Error('素材 id 生成失败');
  }

  private assetRow(id: string): AssetRow | undefined {
    if (!ASSET_ID_RE.test(id)) return undefined;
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
      name: version.name,
      author: asset.author,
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
      iconUrl: this.fileUrl(asset.id, version.textureFile),
      previewUrl: this.fileUrl(asset.id, version.previewFile),
      updatedAt: version.updatedAt,
    };
  }

  private metaFromRow(row: MetaRow): AssetMeta {
    const subscribedVersion = row.subscribed_version ?? null;
    return {
      id: row.id,
      kind: row.kind as AssetKind,
      name: row.name,
      author: row.author,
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
      iconUrl: this.fileUrl(row.id, row.texture_file),
      previewUrl: this.fileUrl(row.id, row.preview_file),
      updatedAt: row.updated_at,
    };
  }

  private versionMeta(assetId: string, row: AssetVersionRow): AssetVersionMeta {
    return {
      version: row.version,
      name: row.name,
      tags: parseTags(row.tags),
      published: !!row.published,
      updatedAt: row.updatedAt,
      iconUrl: this.fileUrl(assetId, row.textureFile),
      previewUrl: this.fileUrl(assetId, row.previewFile),
    };
  }

  private fileUrl(assetId: string, file: string | null): string | null {
    return file ? `/static/assets/${assetId}/${file}` : null;
  }

  private assetDir(assetId: string): string {
    if (!ASSET_ID_RE.test(assetId)) {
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
