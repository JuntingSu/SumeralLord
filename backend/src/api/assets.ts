// 素材库 API：个人/订阅/社区列表、详情、创建、新版本、发布、订阅。
// 本期只支持地形素材的创建；触发器组合只保留 kind 与读取能力。
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import {
  ASSET_SCOPES,
  ASSET_SORTS,
  ERROR_CODES,
  TERRAIN_SLOT_MAX,
  TERRAIN_SLOT_MIN,
  WORKSHOP_FILTERS,
  isValidAssetId,
  WORKSHOP_SORTS,
} from '@dl/shared';
import type {
  AssetBatchResult,
  AssetKind,
  AssetListResult,
  AssetRefKey,
  AssetScope,
  AssetSort,
  CommunityWorkListResult,
  TerrainRef,
  TerrainResolveResult,
  WorkshopFilter,
  WorkshopSort,
} from '@dl/shared';
import { AssetError } from '../assets/store.js';
import { authPreHandler } from '../auth/guard.js';
import { authenticateBearer } from '../auth/jwt.js';
import { fail, ok } from '../utils/respond.js';

const ASSET_BODY_LIMIT = 16 * 1024 * 1024;
const KINDS = new Set<string>(['all', 'terrain', 'trigger_combo']);

interface ListQuery {
  scope?: string;
  kind?: string;
  search?: string;
  sort?: string;
  page?: string;
  pageSize?: string;
}

interface WorkshopQuery {
  type?: string;
  search?: string;
  sort?: string;
  page?: string;
  pageSize?: string;
}

function sendError(reply: FastifyReply, err: unknown): unknown {
  if (err instanceof AssetError) {
    return fail(reply, err.status, err.code, err.message);
  }
  throw err;
}

function parseScope(raw: string | undefined): AssetScope {
  return (ASSET_SCOPES as readonly string[]).includes(raw ?? '') ? (raw as AssetScope) : 'mine';
}

function parseKind(raw: string | undefined): AssetKind | 'all' {
  return raw && KINDS.has(raw) ? (raw as AssetKind | 'all') : 'all';
}

function parseSort(raw: string | undefined): AssetSort {
  return (ASSET_SORTS as readonly string[]).includes(raw ?? '') ? (raw as AssetSort) : 'recent';
}

function parseWorkshopFilter(raw: string | undefined): WorkshopFilter {
  return (WORKSHOP_FILTERS as readonly string[]).includes(raw ?? '')
    ? (raw as WorkshopFilter)
    : 'all';
}

function parseWorkshopSort(raw: string | undefined): WorkshopSort {
  return (WORKSHOP_SORTS as readonly string[]).includes(raw ?? '')
    ? (raw as WorkshopSort)
    : 'heat';
}

const MAX_REFS = TERRAIN_SLOT_MAX - TERRAIN_SLOT_MIN + 1;

function parseAssetRefs(raw: unknown): AssetRefKey[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_REFS) return null;
  const out: AssetRefKey[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
    const e = entry as Record<string, unknown>;
    if (typeof e.id !== 'string' || !isValidAssetId(e.id)) return null;
    if (typeof e.version !== 'number' || !Number.isInteger(e.version) || e.version < 1) return null;
    out.push({ id: e.id, version: e.version });
  }
  return out;
}

function parseTerrainRefs(raw: unknown): TerrainRef[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_REFS) return null;
  const out: TerrainRef[] = [];
  const slots = new Set<number>();
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
    const e = entry as Record<string, unknown>;
    if (typeof e.slot !== 'number' || !Number.isInteger(e.slot)) return null;
    if (e.slot < TERRAIN_SLOT_MIN || e.slot > TERRAIN_SLOT_MAX) return null;
    if (typeof e.asset_id !== 'string' || !isValidAssetId(e.asset_id)) return null;
    if (typeof e.version !== 'number' || !Number.isInteger(e.version) || e.version < 1) return null;
    if (slots.has(e.slot)) return null;
    slots.add(e.slot);
    out.push({ slot: e.slot, asset_id: e.asset_id, version: e.version });
  }
  return out;
}

export const assetRoutes: FastifyPluginAsync = async (app) => {
  // 列表：mine/subscribed 需登录；community 公开（带 token 时回填 subscribed 状态）
  app.get('/api/assets', async (request, reply) => {
    const q = request.query as ListQuery;
    const scope = parseScope(q.scope);
    const auth = authenticateBearer(request.headers.authorization);
    if ((scope === 'mine' || scope === 'subscribed') && !auth) {
      return fail(reply, 401, ERROR_CODES.AUTH_FAILED, '未登录或凭证已过期');
    }
    const result = app.assets.list(scope, auth?.userId, {
      search: q.search,
      kind: parseKind(q.kind),
      sort: parseSort(q.sort),
      page: Number(q.page),
      pageSize: Number(q.pageSize),
    });
    return ok(reply, result satisfies AssetListResult);
  });

  app.get('/api/assets/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const { version } = request.query as { version?: string };
    const auth = authenticateBearer(request.headers.authorization);
    if (version !== undefined) {
      const n = Number(version);
      if (!Number.isInteger(n) || n < 1) {
        return fail(reply, 400, ERROR_CODES.INVALID_PARAMS, '版本号必须是正整数');
      }
      const detail = app.assets.versionDetail(id, n, auth?.userId);
      if (!detail) return fail(reply, 404, ERROR_CODES.ASSET_NOT_FOUND, '素材版本不存在');
      return ok(reply, detail);
    }
    const detail = app.assets.detail(id, auth?.userId);
    if (!detail) return fail(reply, 404, ERROR_CODES.ASSET_NOT_FOUND, '素材不存在');
    return ok(reply, detail);
  });

  // 批量查询：地图编辑器加载 terrain_refs 的名称/作者/缩略图
  app.post('/api/assets/batch', async (request, reply) => {
    const auth = authenticateBearer(request.headers.authorization);
    const body = (request.body ?? {}) as { refs?: unknown };
    const refs = parseAssetRefs(body.refs);
    if (!refs) return fail(reply, 400, ERROR_CODES.INVALID_PARAMS, 'refs 参数非法');
    return ok(reply, app.assets.batchMeta(refs, auth?.userId) satisfies AssetBatchResult);
  });

  // 运行时解析：把地图 terrain_refs 解析成地形定义（本地 PVE 测试/编辑器预览）
  app.post('/api/assets/resolve', async (request, reply) => {
    const auth = authenticateBearer(request.headers.authorization);
    const body = (request.body ?? {}) as { refs?: unknown; allowDrafts?: unknown };
    const refs = parseTerrainRefs(body.refs);
    if (!refs) return fail(reply, 400, ERROR_CODES.INVALID_PARAMS, 'refs 参数非法');
    const result = app.assets.resolveTerrainRefs(refs, auth?.userId, {
      allowUnpublishedOwner: body.allowDrafts === true,
    });
    return ok(reply, result satisfies TerrainResolveResult);
  });

  // 创意工坊：社区地形 / 触发器组合 / 地图统一列表（需要登录以回填订阅状态）
  app.get('/api/community/works', { preHandler: authPreHandler }, async (request, reply) => {
    const user = request.user!;
    const q = request.query as WorkshopQuery;
    const result = app.assets.listWorks(user.userId, {
      type: parseWorkshopFilter(q.type),
      search: q.search,
      sort: parseWorkshopSort(q.sort),
      page: Number(q.page),
      pageSize: Number(q.pageSize),
    });
    return ok(reply, result satisfies CommunityWorkListResult);
  });

  // 创建素材（首版 v1，未发布）：body.kind 区分地形 / 触发器组合
  app.post(
    '/api/assets',
    { preHandler: authPreHandler, bodyLimit: ASSET_BODY_LIMIT },
    async (request, reply) => {
      const user = request.user!;
      const body = (request.body ?? {}) as { kind?: unknown };
      try {
        if (body.kind === 'trigger_combo') {
          return ok(reply, app.assets.createCombo(user.userId, user.username, request.body));
        }
        return ok(reply, app.assets.createTerrain(user.userId, user.username, request.body));
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  // 新版本：保存即 vN+1，自动未发布；旧版本 published 标记不变
  app.post(
    '/api/assets/:id/versions',
    { preHandler: authPreHandler, bodyLimit: ASSET_BODY_LIMIT },
    async (request, reply) => {
      const user = request.user!;
      const { id } = request.params as { id: string };
      try {
        return ok(reply, app.assets.createVersion(user.userId, id, request.body));
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  // 修改未发布地形 id（发布后锁定）
  app.post('/api/assets/:id/rename', { preHandler: authPreHandler }, async (request, reply) => {
    const user = request.user!;
    const { id } = request.params as { id: string };
    const body = (request.body ?? {}) as { id?: unknown };
    try {
      return ok(reply, app.assets.rename(user.userId, id, body.id));
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post('/api/assets/:id/publish', { preHandler: authPreHandler }, async (request, reply) => {
    const user = request.user!;
    const { id } = request.params as { id: string };
    try {
      return ok(reply, app.assets.publish(user.userId, id));
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post('/api/assets/:id/unpublish', { preHandler: authPreHandler }, async (request, reply) => {
    const user = request.user!;
    const { id } = request.params as { id: string };
    try {
      return ok(reply, app.assets.unpublish(user.userId, id));
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post('/api/assets/:id/subscribe', { preHandler: authPreHandler }, async (request, reply) => {
    const user = request.user!;
    const { id } = request.params as { id: string };
    const body = (request.body ?? {}) as { version?: unknown };
    if (body.version !== undefined && (typeof body.version !== 'number' || !Number.isInteger(body.version))) {
      return fail(reply, 400, ERROR_CODES.INVALID_PARAMS, '版本号必须是整数');
    }
    try {
      return ok(
        reply,
        app.assets.subscribe(user.userId, id, body.version as number | undefined),
      );
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.delete('/api/assets/:id/subscribe', { preHandler: authPreHandler }, async (request, reply) => {
    const user = request.user!;
    const { id } = request.params as { id: string };
    try {
      return ok(reply, app.assets.unsubscribe(user.userId, id));
    } catch (err) {
      return sendError(reply, err);
    }
  });
};
