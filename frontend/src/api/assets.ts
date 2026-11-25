import type {
  AssetBatchResult,
  AssetDetail,
  AssetKind,
  AssetListResult,
  AssetRefKey,
  AssetScope,
  AssetSort,
  TerrainAssetInput,
  TerrainRef,
  TerrainResolveResult,
  TriggerComboAssetInput,
} from '@dl/shared';
import { api } from './client';

export interface AssetListQuery {
  scope: AssetScope;
  search?: string;
  kind?: AssetKind | 'all';
  sort?: AssetSort;
  page?: number;
  pageSize?: number;
}

function queryString(q: AssetListQuery): string {
  const params = new URLSearchParams();
  params.set('scope', q.scope);
  if (q.search) params.set('search', q.search);
  if (q.kind && q.kind !== 'all') params.set('kind', q.kind);
  if (q.sort) params.set('sort', q.sort);
  if (q.page) params.set('page', String(q.page));
  if (q.pageSize) params.set('pageSize', String(q.pageSize));
  return `?${params.toString()}`;
}

export function listAssets(q: AssetListQuery): Promise<AssetListResult> {
  return api<AssetListResult>(`/api/assets${queryString(q)}`);
}

export function getAsset(id: string): Promise<AssetDetail> {
  return api<AssetDetail>(`/api/assets/${encodeURIComponent(id)}`);
}

/** 按精确版本取详情（地图查看只读页使用） */
export function getAssetVersion(id: string, version: number): Promise<AssetDetail> {
  return api<AssetDetail>(`/api/assets/${encodeURIComponent(id)}?version=${version}`);
}

/** 批量查询素材元数据（地图编辑器地形栏使用） */
export function batchAssetMeta(refs: AssetRefKey[]): Promise<AssetBatchResult> {
  return api<AssetBatchResult>('/api/assets/batch', {
    method: 'POST',
    body: JSON.stringify({ refs }),
  });
}

/** 解析地图地形引用为运行时可用的地形定义（本地 PVE 测试使用） */
export function resolveTerrainRefs(
  refs: TerrainRef[],
  allowDrafts = false,
): Promise<TerrainResolveResult> {
  return api<TerrainResolveResult>('/api/assets/resolve', {
    method: 'POST',
    body: JSON.stringify({ refs, allowDrafts }),
  });
}

export function createTerrainAsset(input: TerrainAssetInput): Promise<AssetDetail> {
  return api<AssetDetail>('/api/assets', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function renameTerrainAsset(id: string, nextId: string): Promise<AssetDetail> {
  return api<AssetDetail>(`/api/assets/${encodeURIComponent(id)}/rename`, {
    method: 'POST',
    body: JSON.stringify({ id: nextId }),
  });
}

export function createTerrainVersion(id: string, input: TerrainAssetInput): Promise<AssetDetail> {
  return api<AssetDetail>(`/api/assets/${encodeURIComponent(id)}/versions`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function createComboAsset(input: TriggerComboAssetInput): Promise<AssetDetail> {
  return api<AssetDetail>('/api/assets', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function createComboVersion(
  id: string,
  input: TriggerComboAssetInput,
): Promise<AssetDetail> {
  return api<AssetDetail>(`/api/assets/${encodeURIComponent(id)}/versions`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function publishAsset(id: string): Promise<AssetDetail> {
  return api<AssetDetail>(`/api/assets/${encodeURIComponent(id)}/publish`, { method: 'POST' });
}

export function unpublishAsset(id: string): Promise<AssetDetail> {
  return api<AssetDetail>(`/api/assets/${encodeURIComponent(id)}/unpublish`, { method: 'POST' });
}

export function subscribeAsset(id: string, version?: number): Promise<AssetDetail> {
  return api<AssetDetail>(`/api/assets/${encodeURIComponent(id)}/subscribe`, {
    method: 'POST',
    ...(version !== undefined ? { body: JSON.stringify({ version }) } : {}),
  });
}

export function unsubscribeAsset(id: string): Promise<AssetDetail> {
  return api<AssetDetail>(`/api/assets/${encodeURIComponent(id)}/subscribe`, { method: 'DELETE' });
}
