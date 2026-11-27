// 创意工坊：社区地形 / 触发器组合 / 地图统一列表；热度 = 引用值或点赞数。
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type {
  AssetMeta,
  CommunityWorkItem,
  CommunityWorkListResult,
  WorkshopFilter,
  WorkshopSort,
} from '@dl/shared';
import { listCommunityWorks } from '../api/workshop';
import { getCommunityMapPreview } from '../api/userMaps';
import { subscribeAsset, unsubscribeAsset } from '../api/assets';
import { ASSET_KIND_LABEL } from '../lib/assetKind';
import { useAuth } from '../stores/auth';
import { AssetCard } from '../components/AssetCard';
import { AssetDetailDialog } from '../components/AssetDetailDialog';
import { MapCard, type GalleryMapMeta } from '../components/MapCard';
import { MapPreviewDialog } from '../components/MapPreviewDialog';
import { PaginationBar } from '../components/PaginationBar';
import { PAGE_SHELL } from '../lib/uiClasses';

const PAGE_SIZE = 12;

const TYPE_OPTIONS: Array<{ value: WorkshopFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'terrain', label: ASSET_KIND_LABEL.terrain },
  { value: 'trigger_combo', label: ASSET_KIND_LABEL.trigger_combo },
  { value: 'map', label: '地图' },
];

const SORT_OPTIONS: Array<{ value: WorkshopSort; label: string }> = [
  { value: 'heat', label: '热度' },
  { value: 'recent', label: '最近更新' },
  { value: 'oldest', label: '最早更新' },
  { value: 'title_asc', label: '名称 A→Z' },
  { value: 'title_desc', label: '名称 Z→A' },
];

function toAssetMeta(item: CommunityWorkItem): AssetMeta {
  return {
    id: item.id,
    kind: item.type === 'trigger_combo' ? 'trigger_combo' : 'terrain',
    ownerId: item.ownerId ?? 0,
    name: item.title,
    author: item.author,
    tags: item.tags,
    version: item.version ?? 1,
    published: !!item.published,
    hasPublished: item.latestPublishedVersion !== null && item.latestPublishedVersion !== undefined,
    latestPublishedVersion: item.latestPublishedVersion ?? null,
    referenceCount: item.referenceCount ?? item.heat,
    subscribed: !!item.subscribed,
    subscribedVersion: item.subscribedVersion ?? null,
    hasNewerVersion: !!item.hasNewerVersion,
    iconUrl: item.iconUrl ?? null,
    previewUrl: item.previewUrl ?? null,
    updatedAt: item.updatedAt,
  };
}

function toMapMeta(item: CommunityWorkItem): GalleryMapMeta {
  return {
    id: item.id,
    title: item.title,
    author: item.author,
    description: item.description ?? '',
    playerNum: item.playerNum ?? 0,
    row: item.row ?? 0,
    column: item.column ?? 0,
    tags: item.tags,
    hasTriggers: item.hasTriggers,
    updatedAt: item.updatedAt,
    likes: item.likes ?? item.heat,
    published: true,
  };
}

export default function Workshop() {
  const navigate = useNavigate();
  const user = useAuth((s) => s.user);
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [type, setType] = useState<WorkshopFilter>('all');
  const [sort, setSort] = useState<WorkshopSort>('heat');
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<CommunityWorkListResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [selectedAsset, setSelectedAsset] = useState<CommunityWorkItem | null>(null);
  const [selectedMap, setSelectedMap] = useState<CommunityWorkItem | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError('');
    listCommunityWorks({ type, search, sort, page, pageSize: PAGE_SIZE })
      .then((data) => {
        if (!alive) return;
        setResult(data);
        const totalPages = Math.max(1, Math.ceil(data.total / data.pageSize));
        if (data.page > totalPages) setPage(totalPages);
      })
      .catch((err: unknown) => {
        if (alive) setError(err instanceof Error ? err.message : '创意工坊加载失败');
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [type, search, sort, page, refreshKey]);

  const totalPages = useMemo(
    () => Math.max(1, Math.ceil((result?.total ?? 0) / Math.max(1, result?.pageSize ?? PAGE_SIZE))),
    [result],
  );

  const runAssetAction = async (id: string, action: () => Promise<unknown>) => {
    setBusyId(id);
    setError('');
    try {
      await action();
      setSelectedAsset(null);
      setRefreshKey((key) => key + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className={PAGE_SHELL}>
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-700 px-4 py-3 sm:px-6">
        <div className="flex flex-wrap items-center gap-3">
          <Link to="/modes" className="text-sm text-emerald-400 hover:underline">
            ← 模式选择
          </Link>
          <h1 className="text-sm font-medium text-slate-300">创意工坊</h1>
        </div>
        <span className="text-xs text-slate-500">社区地形、触发器宏与地图</span>
      </header>

      <main className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6">
        {error ? (
          <div className="mb-4 rounded bg-red-900/50 px-3 py-2 text-sm text-red-200" role="alert">
            {error}
          </div>
        ) : null}

        <div className="mb-4 flex flex-wrap items-center gap-2">
          <input
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="搜索作品名 / tag / 作者"
            className="w-full max-w-xs rounded bg-slate-800 px-3 py-2 text-sm text-white outline-none ring-1 ring-slate-700 focus:ring-2 focus:ring-emerald-500"
          />
          <div className="ml-auto flex flex-wrap items-center gap-2 text-sm text-slate-400">
            <span>类型</span>
            <select
              value={type}
              aria-label="类型筛选"
              onChange={(e) => {
                setType(e.target.value as WorkshopFilter);
                setPage(1);
              }}
              className="rounded bg-slate-800 px-2 py-1.5 text-sm text-slate-200 outline-none ring-1 ring-slate-700 focus:ring-2 focus:ring-emerald-500"
            >
              {TYPE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            <span>排序</span>
            <select
              value={sort}
              aria-label="排序"
              onChange={(e) => {
                setSort(e.target.value as WorkshopSort);
                setPage(1);
              }}
              className="rounded bg-slate-800 px-2 py-1.5 text-sm text-slate-200 outline-none ring-1 ring-slate-700 focus:ring-2 focus:ring-emerald-500"
            >
              {SORT_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {loading ? (
          <p className="py-16 text-center text-sm text-slate-500">加载中…</p>
        ) : !result || result.workList.length === 0 ? (
          <p className="py-16 text-center text-sm text-slate-500">创意工坊里还没有作品。</p>
        ) : (
          <>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {result.workList.map((item) =>
                item.type === 'map' ? (
                  <MapCard
                    key={`map:${item.id}`}
                    meta={toMapMeta(item)}
                    heat={item.heat}
                    loadPreview={getCommunityMapPreview}
                    onClick={() => setSelectedMap(item)}
                  />
                ) : (
                  <AssetCard
                    key={`asset:${item.id}`}
                    asset={toAssetMeta(item)}
                    mode="community"
                    heat={item.heat}
                    onClick={() => setSelectedAsset(item)}
                  />
                ),
              )}
            </div>
            <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
              <span className="text-sm text-slate-500">共 {result.total} 个作品</span>
              <PaginationBar page={page} totalPages={totalPages} onChange={setPage} />
            </div>
          </>
        )}
      </main>

      {selectedAsset ? (
        <AssetDetailDialog
          asset={toAssetMeta(selectedAsset)}
          heat={selectedAsset.heat}
          onClose={() => setSelectedAsset(null)}
          actions={
            <>
              {selectedAsset.type === 'terrain' && selectedAsset.subscribed ? (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedAsset(null);
                    navigate(`/profile/assets/${selectedAsset.id}/view`);
                  }}
                  className="rounded bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-500"
                >
                  浏览
                </button>
              ) : null}
              {selectedAsset.subscribed ? (
                <button
                  type="button"
                  disabled={busyId === selectedAsset.id}
                  onClick={() =>
                    void runAssetAction(selectedAsset.id, () =>
                      unsubscribeAsset(selectedAsset.id),
                    )
                  }
                  className="rounded bg-slate-700 px-4 py-2 text-sm text-slate-200 hover:bg-slate-600 disabled:opacity-50"
                >
                  取消订阅
                </button>
              ) : (
                <button
                  type="button"
                  disabled={
                    busyId === selectedAsset.id ||
                    (user !== null && selectedAsset.ownerId === user.id)
                  }
                  title={
                    user !== null && selectedAsset.ownerId === user.id
                      ? '不能订阅自己的素材'
                      : undefined
                  }
                  onClick={() =>
                    void runAssetAction(selectedAsset.id, () => subscribeAsset(selectedAsset.id))
                  }
                  className="rounded bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  订阅
                </button>
              )}
              {selectedAsset.subscribed && selectedAsset.hasNewerVersion ? (
                <button
                  type="button"
                  disabled={busyId === selectedAsset.id}
                  onClick={() =>
                    void runAssetAction(selectedAsset.id, () => subscribeAsset(selectedAsset.id))
                  }
                  className="rounded bg-amber-600 px-4 py-2 text-sm font-medium text-white hover:bg-amber-500 disabled:opacity-50"
                >
                  更新到 v{selectedAsset.latestPublishedVersion}
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => setSelectedAsset(null)}
                className="rounded bg-slate-700 px-4 py-2 text-sm text-slate-200 hover:bg-slate-600"
              >
                关闭
              </button>
            </>
          }
        />
      ) : null}

      {selectedMap ? (
        <MapPreviewDialog
          meta={toMapMeta(selectedMap)}
          heat={selectedMap.heat}
          loadPreview={getCommunityMapPreview}
          onClose={() => setSelectedMap(null)}
          actions={
            <button
              type="button"
              onClick={() => setSelectedMap(null)}
              className="rounded bg-slate-700 px-4 py-2 text-sm text-slate-200 hover:bg-slate-600"
            >
              关闭
            </button>
          }
        />
      ) : null}
    </div>
  );
}
