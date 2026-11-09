// 触发器组合编辑器预留页：路由与返回路径先落地，具体编辑能力后续接入。
import { Link, useParams, useSearchParams } from 'react-router-dom';

export default function TriggerComboEditor() {
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const fromModes = searchParams.get('from') === 'modes';
  const backTo = fromModes ? '/modes' : '/profile/assets';

  return (
    <div className="flex min-h-screen flex-col bg-slate-900 text-white">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-700 px-4 py-2.5 lg:px-6">
        <div className="flex flex-wrap items-center gap-3">
          <Link
            to={backTo}
            className="rounded bg-slate-700 px-3 py-1 text-sm text-slate-200 hover:bg-slate-600"
          >
            {fromModes ? '← 模式选择' : '← 素材库'}
          </Link>
          <h1 className="text-sm font-medium text-slate-300">
            {id ? '编辑触发器组合' : '新建触发器组合'}
          </h1>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-2xl flex-1 items-center justify-center px-6 py-10">
        <section className="w-full rounded-2xl border border-slate-700 bg-slate-800 p-8 text-center">
          <div className="mb-4 text-4xl" aria-hidden="true">
            🧩
          </div>
          <h2 className="text-lg font-semibold">触发器组合编辑器</h2>
          <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-slate-400">
            页面与路由已预留。后续将在这里创建可复用、可发布、可订阅的触发器组合素材，
            并支持把组合导入地图触发器。
          </p>
          {id ? (
            <p className="mt-4 text-xs text-slate-500">素材编号：{id}</p>
          ) : null}
          <Link
            to={backTo}
            className="mt-6 inline-block rounded bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-500"
          >
            返回{fromModes ? '模式选择' : '我的素材库'}
          </Link>
        </section>
      </main>
    </div>
  );
}
