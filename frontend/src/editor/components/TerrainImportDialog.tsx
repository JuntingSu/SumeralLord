// 地图编辑器「导入地形」弹窗：个人地形 / 订阅地形，点击导入到当前地图 terrain_refs。
import { useEffect, useMemo, useState } from 'react';
import type { AssetListResult, AssetMeta, AssetScope } from '@dl/shared';
import { listAssets } from '../../api/assets';

interface Props {
  open: boolean;
  importedIds: ReadonlySet<string>;
  onClose: () => void;
  onPick: (asset: AssetMeta) => void;
}

const PAGE_SIZE = 8;

export function TerrainImportDialog({ open, importedIds, onClose, onPick }: Props) {
  const [scope, setScope] = useState<AssetScope>('mine');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<AssetListResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setPage(1);
  }, [scope, search, open]);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setLoading(true);
    setError('');
    const timer = window.setTimeout(() => {
      listAssets({ scope, kind: 'terrain', search: search.trim() || undefined, page, pageSize: PAGE_SIZE })
        .then((result) => {
          if (alive) setData(result);
        })
        .catch((err: unknown) => {
          if (alive) setError(err instanceof Error ? err.message : '地形列表加载失败');
        })
        .finally(() => {
          if (alive) setLoading(false);
        });
    }, 180);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [open, scope, search, page]);

  const totalPages = useMemo(
    () => Math.max(1, Math.ceil((data?.total ?? 0) / PAGE_SIZE)),
    [data?.total],
  );

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4"
      onClick={onClose}
    >
      <div
        className="flex max-h-[82vh] w-full max-w-3xl flex-col rounded-lg border border-slate-600 bg-slate-800 text-slate-100 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-slate-700 px-4 py-3">
          <h3 className="text-sm font-medium">导入地形</h3>
          <button
            type="button"
            className="rounded px-2 py-1 text-slate-300 hover:bg-slate-700"
            onClick={onClose}
          >
            ✕
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-b border-slate-700 px-4 py-2">
          <div className="flex overflow-hidden rounded border border-slate-600">
            {(['mine', 'subscribed'] as const).map((s) => (
              <button
                key={s}
                type="button"
                className={`px-3 py-1 text-xs ${scope === s ? 'bg-sky-600 text-white' : 'bg-slate-700 text-slate-200'}`}
                onClick={() => setScope(s)}
              >
                {s === 'mine' ? '我的地形' : '订阅地形'}
              </button>
            ))}
          </div>
          <input
            className="min-w-0 flex-1 rounded border border-slate-600 bg-slate-900 px-2 py-1 text-xs outline-none focus:border-sky-500"
            placeholder="搜索名称 / 作者 / 标签"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>

        <div className="min-h-[240px] flex-1 overflow-auto px-4 py-3">
          {loading ? <p className="text-xs text-slate-400">加载中…</p> : null}
          {error ? <p className="text-xs text-rose-400">{error}</p> : null}
          {!loading && !error && (data?.assetList.length ?? 0) === 0 ? (
            <p className="py-10 text-center text-xs text-slate-400">
              {scope === 'mine' ? '还没有自己的地形，先去地形编辑器创建一个。' : '还没有订阅地形。'}
            </p>
          ) : null}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
            {(data?.assetList ?? []).map((asset) => {
              const imported = importedIds.has(asset.id);
              const img = asset.previewUrl ?? asset.iconUrl;
              return (
                <div
                  key={asset.id}
                  className="flex flex-col overflow-hidden rounded border border-slate-600 bg-slate-900"
                >
                  <div className="flex h-24 items-center justify-center bg-slate-950">
                    {img ? (
                      <img src={img} alt={asset.name} className="h-full w-full object-contain" />
                    ) : (
                      <span className="text-[10px] text-slate-500">无贴图</span>
                    )}
                  </div>
                  <div className="flex flex-1 flex-col gap-0.5 px-2 py-1.5">
                    <span className="truncate text-xs font-medium" title={asset.name}>
                      {asset.name}
                    </span>
                    <span className="truncate text-[10px] text-slate-400">
                      {asset.author} · v{asset.version}
                      {!asset.published ? ' · 未发布' : ''}
                    </span>
                    <button
                      type="button"
                      disabled={imported}
                      className={`mt-1 rounded px-2 py-1 text-[11px] ${
                        imported
                          ? 'cursor-not-allowed bg-slate-700 text-slate-500'
                          : 'bg-sky-600 text-white hover:bg-sky-500'
                      }`}
                      onClick={() => onPick(asset)}
                    >
                      {imported ? '已引用' : '导入'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="flex items-center justify-between border-t border-slate-700 px-4 py-2 text-xs text-slate-400">
          <span>共 {data?.total ?? 0} 个</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="rounded bg-slate-700 px-2 py-1 disabled:opacity-40"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              上一页
            </button>
            <span>
              {page} / {totalPages}
            </span>
            <button
              type="button"
              className="rounded bg-slate-700 px-2 py-1 disabled:opacity-40"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            >
              下一页
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
