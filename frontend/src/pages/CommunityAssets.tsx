import { useCallback, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { AssetSort } from '@dl/shared';
import { AssetGallery, type AssetGallerySort } from '../components/AssetGallery';
import { listAssets, subscribeAsset, unsubscribeAsset } from '../api/assets';
import { useAuth } from '../stores/auth';

const SORTS: AssetGallerySort[] = [
  { value: 'recent', label: '最近更新' },
  { value: 'oldest', label: '最早更新' },
  { value: 'name_asc', label: '名称 A→Z' },
  { value: 'name_desc', label: '名称 Z→A' },
  { value: 'references', label: '引用值' },
];

export default function CommunityAssets() {
  const navigate = useNavigate();
  const user = useAuth((s) => s.user);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

  const fetchPage = useCallback(
    (q: { scope: 'mine' | 'subscribed' | 'community'; search: string; sort: AssetSort; kind: 'all' | 'terrain' | 'trigger_combo'; page: number; pageSize: number }) =>
      listAssets(q),
    [],
  );

  const run = async (id: string, action: () => Promise<unknown>, close: () => void) => {
    setBusyId(id);
    setError('');
    try {
      await action();
      close();
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败');
      close();
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="min-h-screen bg-slate-900 text-white">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-700 px-4 py-3 sm:px-6">
        <div className="flex items-center gap-3">
          <Link
            to="/profile/assets"
            className="rounded bg-slate-700 px-3 py-1 text-sm text-slate-200 hover:bg-slate-600"
          >
            ← 我的素材库
          </Link>
          <h1 className="text-sm font-medium text-slate-300">社区素材库</h1>
        </div>
        <span className="text-xs text-slate-500">订阅后即可在我的素材库中查看</span>
      </header>

      <main className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6">
        {error ? (
          <div className="mb-4 rounded bg-red-900/50 px-3 py-2 text-sm text-red-200" role="alert">
            {error}
          </div>
        ) : null}

        <AssetGallery
          scope="community"
          fetchPage={fetchPage}
          sorts={SORTS}
          defaultSort="recent"
          emptyText="社区里还没有已发布的素材。"
          renderActions={(asset, { refresh }) => {
            const busy = busyId === asset.id;
            const isOwner = user !== null && asset.ownerId === user.id;
            return (
              <>
                {asset.kind === 'terrain' && asset.subscribed ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => navigate(`/profile/assets/${asset.id}/view`)}
                    className="rounded bg-slate-700 px-4 py-2 text-sm text-slate-200 hover:bg-slate-600 disabled:opacity-50"
                  >
                    浏览
                  </button>
                ) : null}
                {asset.subscribed ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void run(asset.id, () => unsubscribeAsset(asset.id), refresh)}
                    className="rounded bg-slate-700 px-4 py-2 text-sm text-slate-200 hover:bg-slate-600 disabled:opacity-50"
                  >
                    取消订阅
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={busy || isOwner}
                    title={isOwner ? '不能订阅自己的素材' : undefined}
                    onClick={() => void run(asset.id, () => subscribeAsset(asset.id), refresh)}
                    className="rounded bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    订阅
                  </button>
                )}
                {asset.subscribed && asset.hasNewerVersion ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void run(asset.id, () => subscribeAsset(asset.id), refresh)}
                    className="rounded bg-amber-600 px-4 py-2 text-sm font-medium text-white hover:bg-amber-500 disabled:opacity-50"
                  >
                    更新到 v{asset.latestPublishedVersion}
                  </button>
                ) : null}
              </>
            );
          }}
        />
      </main>
    </div>
  );
}
