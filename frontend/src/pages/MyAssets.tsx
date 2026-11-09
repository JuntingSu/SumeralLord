import { useCallback, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { AssetSort } from '@dl/shared';
import { AssetGallery, type AssetGallerySort } from '../components/AssetGallery';
import {
  listAssets,
  publishAsset,
  subscribeAsset,
  unpublishAsset,
  unsubscribeAsset,
} from '../api/assets';

const SORTS: AssetGallerySort[] = [
  { value: 'recent', label: '最近更新' },
  { value: 'oldest', label: '最早更新' },
  { value: 'name_asc', label: '名称 A→Z' },
  { value: 'name_desc', label: '名称 Z→A' },
  { value: 'references', label: '引用值' },
];

export default function MyAssets() {
  const navigate = useNavigate();
  const [scope, setScope] = useState<'mine' | 'subscribed'>('mine');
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
          <Link to="/profile" className="rounded bg-slate-700 px-3 py-1 text-sm text-slate-200 hover:bg-slate-600">
            ← 个人中心
          </Link>
          <h1 className="text-sm font-medium text-slate-300">我的素材库</h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            to="/profile/assets/community"
            className="rounded bg-slate-700 px-3 py-1.5 text-sm text-slate-200 hover:bg-slate-600"
          >
            社区素材库
          </Link>
          <button
            type="button"
            onClick={() => navigate('/profile/assets/new')}
            className="rounded bg-emerald-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-emerald-500"
          >
            ＋ 新建地形
          </button>
          <button
            type="button"
            onClick={() => navigate('/profile/assets/combo/new')}
            className="rounded bg-sky-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-sky-500"
          >
            ＋ 新建触发器组合
          </button>
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6">
        {error ? (
          <div className="mb-4 rounded bg-red-900/50 px-3 py-2 text-sm text-red-200" role="alert">
            {error}
          </div>
        ) : null}

        <AssetGallery
          key={scope}
          scope={scope}
          fetchPage={fetchPage}
          sorts={SORTS}
          defaultSort="recent"
          emptyText={
            scope === 'mine'
              ? '还没有素材。点击「新建地形」或「新建触发器组合」开始创作。'
              : '还没有订阅素材。去社区素材库看看。'
          }
          headerLeft={
            <div className="flex overflow-hidden rounded ring-1 ring-slate-700" role="group" aria-label="素材范围">
              <button
                type="button"
                onClick={() => setScope('mine')}
                className={`px-3 py-1.5 text-sm ${
                  scope === 'mine' ? 'bg-emerald-600 text-white' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                }`}
              >
                我的素材
              </button>
              <button
                type="button"
                onClick={() => setScope('subscribed')}
                className={`px-3 py-1.5 text-sm ${
                  scope === 'subscribed'
                    ? 'bg-emerald-600 text-white'
                    : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                }`}
              >
                订阅素材
              </button>
            </div>
          }
          renderActions={(asset, { close, refresh }) => {
            const busy = busyId === asset.id;
            if (scope === 'subscribed') {
              return (
                <>
                  {asset.kind === 'terrain' ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        close();
                        navigate(`/profile/assets/${asset.id}/view`);
                      }}
                      className="rounded bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                    >
                      浏览
                    </button>
                  ) : null}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void run(asset.id, () => unsubscribeAsset(asset.id), refresh)}
                    className="rounded bg-slate-700 px-4 py-2 text-sm text-slate-200 hover:bg-slate-600 disabled:opacity-50"
                  >
                    取消订阅
                  </button>
                  {asset.hasNewerVersion ? (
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
            }
            return (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    close();
                    navigate(
                      asset.kind === 'terrain'
                        ? `/profile/assets/${asset.id}/edit`
                        : `/profile/assets/combo/${asset.id}/edit`,
                    );
                  }}
                  className="rounded bg-slate-700 px-4 py-2 text-sm text-slate-200 hover:bg-slate-600 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  编辑
                </button>
                {asset.published ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void run(asset.id, () => unpublishAsset(asset.id), refresh)}
                    className="rounded bg-slate-700 px-4 py-2 text-sm text-slate-200 hover:bg-slate-600 disabled:opacity-50"
                  >
                    取消发布
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void run(asset.id, () => publishAsset(asset.id), refresh)}
                    className="rounded bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                  >
                    发布
                  </button>
                )}
              </>
            );
          }}
        />
      </main>
    </div>
  );
}
