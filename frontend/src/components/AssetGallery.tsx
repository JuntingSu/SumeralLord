import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { AssetKind, AssetListResult, AssetMeta, AssetScope, AssetSort } from '@dl/shared';
import { ASSET_KIND_LABEL } from '../lib/assetKind';
import { AssetCard } from './AssetCard';
import { AssetDetailDialog } from './AssetDetailDialog';
import { PaginationBar } from './PaginationBar';

export interface AssetGallerySort {
  value: AssetSort;
  label: string;
}

interface Props {
  scope: AssetScope;
  /** 必须用 useCallback 保持稳定，避免重复请求 */
  fetchPage: (q: {
    scope: AssetScope;
    search: string;
    sort: AssetSort;
    kind: AssetKind | 'all';
    page: number;
    pageSize: number;
  }) => Promise<AssetListResult>;
  sorts: AssetGallerySort[];
  defaultSort?: AssetSort;
  renderActions: (
    asset: AssetMeta,
    helpers: { close: () => void; refresh: () => void },
  ) => ReactNode;
  /** 搜索框左侧的切换控件（我的素材/订阅素材） */
  headerLeft?: ReactNode;
  emptyText?: string;
  showKindFilter?: boolean;
}

function columnsForWidth(width: number): number {
  if (width >= 1000) return 3;
  if (width >= 640) return 2;
  return 1;
}

export function AssetGallery({
  scope,
  fetchPage,
  sorts,
  defaultSort = 'recent',
  renderActions,
  headerLeft,
  emptyText = '还没有素材',
  showKindFilter = true,
}: Props) {
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<AssetSort>(defaultSort);
  const [kind, setKind] = useState<AssetKind | 'all'>('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(12);
  const [result, setResult] = useState<AssetListResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<AssetMeta | null>(null);
  const [localRefresh, setLocalRefresh] = useState(0);
  const gridRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [searchInput]);

  useEffect(() => {
    setPage(1);
  }, [scope]);

  useEffect(() => {
    const el = gridRef.current;
    if (!el) return;
    const update = () => {
      const cols = columnsForWidth(el.clientWidth);
      const next = cols * 4;
      setPageSize((prev) => (prev === next ? prev : next));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError('');
    fetchPage({ scope, search, sort, kind, page, pageSize })
      .then((r) => {
        if (!alive) return;
        setResult(r);
        const totalPages = Math.max(1, Math.ceil(r.total / r.pageSize));
        if (r.page > totalPages) setPage(totalPages);
      })
      .catch((err: unknown) => {
        if (alive) setError(err instanceof Error ? err.message : '素材加载失败');
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [fetchPage, scope, search, sort, kind, page, pageSize, localRefresh]);

  const totalPages = useMemo(
    () => Math.max(1, Math.ceil((result?.total ?? 0) / Math.max(1, result?.pageSize ?? pageSize))),
    [result, pageSize],
  );
  const columns = Math.max(1, Math.round(pageSize / 4));

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        {headerLeft}
        <input
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          placeholder="搜索素材名 / tag"
          className="w-full max-w-xs rounded bg-slate-800 px-3 py-2 text-sm text-white outline-none ring-1 ring-slate-700 focus:ring-2 focus:ring-emerald-500"
        />
        <div className="ml-auto flex items-center gap-2 text-sm text-slate-400">
          {showKindFilter ? (
            <>
              <span>类型</span>
              <select
                value={kind}
                aria-label="类型筛选"
                onChange={(e) => {
                  setKind(e.target.value as AssetKind | 'all');
                  setPage(1);
                }}
                className="rounded bg-slate-800 px-2 py-1.5 text-sm text-slate-200 outline-none ring-1 ring-slate-700 focus:ring-2 focus:ring-emerald-500"
              >
                <option value="all">全部</option>
                <option value="terrain">{ASSET_KIND_LABEL.terrain}</option>
                <option value="trigger_combo">{ASSET_KIND_LABEL.trigger_combo}</option>
              </select>
            </>
          ) : null}
          <span>排序</span>
          <select
            value={sort}
            aria-label="排序"
            onChange={(e) => {
              setSort(e.target.value as AssetSort);
              setPage(1);
            }}
            className="rounded bg-slate-800 px-2 py-1.5 text-sm text-slate-200 outline-none ring-1 ring-slate-700 focus:ring-2 focus:ring-emerald-500"
          >
            {sorts.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div
        ref={gridRef}
        className="grid gap-3"
        style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
      >
        {result?.assetList.map((asset) => (
          <AssetCard key={asset.id} asset={asset} mode={scope} onClick={() => setSelected(asset)} />
        ))}
      </div>

      {loading && !result ? (
        <div className="py-12 text-center text-sm text-slate-500">加载素材…</div>
      ) : null}
      {!loading && error ? (
        <div className="rounded bg-red-900/40 px-3 py-2 text-sm text-red-200">{error}</div>
      ) : null}
      {!loading && !error && result && result.assetList.length === 0 ? (
        <div className="py-12 text-center text-sm text-slate-500">{emptyText}</div>
      ) : null}

      <div className="flex flex-col items-center gap-2">
        <PaginationBar page={page} totalPages={totalPages} onChange={setPage} />
        {result ? <span className="text-xs text-slate-500">共 {result.total} 个素材</span> : null}
      </div>

      {selected ? (
        <AssetDetailDialog
          asset={selected}
          onClose={() => setSelected(null)}
          actions={renderActions(selected, {
            close: () => setSelected(null),
            refresh: () => {
              setSelected(null);
              setLocalRefresh((n) => n + 1);
            },
          })}
        />
      ) : null}
    </div>
  );
}
