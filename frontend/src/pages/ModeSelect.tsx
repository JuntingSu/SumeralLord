import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../stores/auth';
import { PVE_TEST_MODE_KEY, PVE_TEST_ORIGIN_KEY } from '../editor/core/handoff';
import { avatarUrl } from '../lib/flags';
import { PAGE_SHELL } from '../lib/uiClasses';

const CARD = 'group flex h-40 flex-col justify-between rounded-2xl border border-slate-700 bg-slate-800 p-5 text-left transition-colors';

export default function ModeSelect() {
  const navigate = useNavigate();
  const user = useAuth((s) => s.user);
  const logout = useAuth((s) => s.logout);
  const [assetChooserOpen, setAssetChooserOpen] = useState(false);

  const handleLogout = () => {
    logout();
    navigate('/login', { replace: true });
  };

  return (
    <div className={PAGE_SHELL}>
      <header className="mx-auto flex w-full max-w-5xl items-center justify-between px-6 pb-2 pt-8">
        <div className="flex items-center gap-3">
          {user && (
            <img
              src={avatarUrl(user.id, user.flag, user.hasSkin)}
              alt=""
              className="h-10 w-9 object-contain"
              onError={(e) => {
                (e.target as HTMLImageElement).style.visibility = 'hidden';
              }}
            />
          )}
          <div>
            <h1 className="text-xl font-semibold">数字领主</h1>
            {user && <p className="text-sm text-slate-400">{user.username}</p>}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Link
            to="/profile"
            className="rounded-lg bg-slate-800 px-4 py-2 text-sm text-slate-300 hover:bg-slate-700"
          >
            个人中心
          </Link>
          <button
            type="button"
            onClick={handleLogout}
            className="rounded-lg bg-slate-800 px-4 py-2 text-sm text-slate-300 hover:bg-slate-700"
          >
            退出登录
          </button>
        </div>
      </header>

      <main className="mx-auto w-full max-w-5xl px-6 py-10">
        <h2 className="mb-5 text-sm font-medium text-slate-400">选择模式</h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Link to="/lobby" className={`${CARD} hover:border-emerald-500 hover:bg-slate-700`}>
            <span className="text-3xl" aria-hidden="true">⚔️</span>
            <span>
              <span className="block text-lg font-semibold">多人对局</span>
              <span className="mt-1 block text-sm text-slate-400">创建/加入房间，与其他玩家实时对战</span>
            </span>
          </Link>

          <Link
            to="/pve"
            onClick={() => {
              try {
                sessionStorage.removeItem(PVE_TEST_MODE_KEY);
                sessionStorage.removeItem(PVE_TEST_ORIGIN_KEY);
              } catch {
                // ignore
              }
            }}
            className={`${CARD} hover:border-emerald-500 hover:bg-slate-700`}
          >
            <span className="text-3xl" aria-hidden="true">🤖</span>
            <span>
              <span className="block text-lg font-semibold">单人 PVE</span>
              <span className="mt-1 block text-sm text-slate-400">挑选地图与 AI 难度，本地进行对局</span>
            </span>
          </Link>

          <Link to="/workshop" className={`${CARD} hover:border-emerald-500 hover:bg-slate-700`}>
            <span className="text-3xl" aria-hidden="true">🎨</span>
            <span>
              <span className="block text-lg font-semibold">创意工坊</span>
              <span className="mt-1 block text-sm text-slate-400">浏览社区地形、触发器组合与地图</span>
            </span>
          </Link>

          <button
            type="button"
            onClick={() => setAssetChooserOpen(true)}
            className={`${CARD} hover:border-emerald-500 hover:bg-slate-700`}
          >
            <span className="text-3xl" aria-hidden="true">🧩</span>
            <span>
              <span className="block text-lg font-semibold">素材编辑器</span>
              <span className="mt-1 block text-sm text-slate-400">编辑地形或触发器组合素材</span>
            </span>
          </button>

          <div
            className={`${CARD} cursor-not-allowed border-slate-700/60 bg-slate-800/40 opacity-60`}
            aria-disabled="true"
            title="战役模式制作中"
          >
            <span className="text-3xl grayscale" aria-hidden="true">🗺️</span>
            <span>
              <span className="block text-lg font-semibold text-slate-400">战役模式</span>
              <span className="mt-1 block text-sm text-slate-500">全新模式制作中，敬请期待</span>
            </span>
          </div>

          <Link to="/mapeditor" className={`${CARD} hover:border-emerald-500 hover:bg-slate-700`}>
            <span className="text-3xl" aria-hidden="true">🧱</span>
            <span>
              <span className="block text-lg font-semibold">地图编辑器</span>
              <span className="mt-1 block text-sm text-slate-400">编辑地图，可直接带入 PVE 游玩</span>
            </span>
          </Link>
        </div>
      </main>

      {assetChooserOpen ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onClick={() => setAssetChooserOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="asset-chooser-title"
            className="w-full max-w-lg rounded-2xl border border-slate-700 bg-slate-800 p-5 text-white shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 id="asset-chooser-title" className="text-lg font-semibold">
              素材编辑器
            </h2>
            <p className="mt-1 text-sm text-slate-400">选择要编辑的素材类型</p>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => navigate('/profile/assets/new?from=modes')}
                className="rounded-xl border border-slate-600 bg-slate-900 p-4 text-left transition-colors hover:border-emerald-500 hover:bg-slate-700"
              >
                <span className="text-2xl" aria-hidden="true">🏔️</span>
                <span className="mt-2 block font-semibold">编辑地形</span>
                <span className="mt-1 block text-xs leading-5 text-slate-400">
                  新建或编辑地形素材，配置邻居、属性与触发器规则
                </span>
              </button>
              <button
                type="button"
                onClick={() => navigate('/profile/assets/combo/new?from=modes')}
                className="rounded-xl border border-slate-600 bg-slate-900 p-4 text-left transition-colors hover:border-emerald-500 hover:bg-slate-700"
              >
                <span className="text-2xl" aria-hidden="true">🧩</span>
                <span className="mt-2 block font-semibold">编辑触发器组合</span>
                <span className="mt-1 block text-xs leading-5 text-slate-400">
                  新建或编辑可复用的触发器组合素材
                </span>
              </button>
            </div>
            <div className="mt-4 flex justify-end">
              <button
                type="button"
                onClick={() => setAssetChooserOpen(false)}
                className="rounded bg-slate-700 px-4 py-2 text-sm text-slate-200 hover:bg-slate-600"
              >
                取消
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
