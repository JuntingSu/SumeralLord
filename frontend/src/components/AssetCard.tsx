import type { AssetMeta, AssetScope } from '@dl/shared';
import { formatEditTime } from './MapCard';

function kindLabel(kind: AssetMeta['kind']): string {
  return kind === 'terrain' ? '地形' : '触发器组合';
}

const KIND_CLASS: Record<AssetMeta['kind'], string> = {
  terrain: 'bg-emerald-900/85 text-emerald-200',
  trigger_combo: 'bg-violet-900/85 text-violet-200',
};

interface Props {
  asset: AssetMeta;
  onClick: () => void;
  /** 列表来源：我的素材优先展示版本/发布状态，订阅与社区展示订阅状态 */
  mode?: AssetScope;
  /** 创意工坊：统一显示热度值 */
  heat?: number;
}

export function AssetCard({ asset, onClick, mode = 'mine', heat }: Props) {
  const icon = asset.previewUrl ?? asset.iconUrl;
  const status =
    mode === 'subscribed' || (mode === 'community' && asset.subscribed)
      ? `订阅 v${asset.subscribedVersion}`
      : asset.published
        ? '已发布'
        : asset.hasPublished
          ? `线上 v${asset.latestPublishedVersion}`
          : '未发布';
  const showUpdate =
    (mode === 'subscribed' || mode === 'community') && asset.subscribed && asset.hasNewerVersion;

  return (
    <button
      type="button"
      onClick={onClick}
      className="group flex flex-col overflow-hidden rounded-xl border border-slate-700 bg-slate-800 text-left transition-colors hover:border-emerald-500 hover:bg-slate-700"
    >
      <div className="relative flex h-36 items-center justify-center overflow-hidden bg-slate-900/60">
        {icon ? (
          <img src={icon} alt="" className="h-28 w-24 object-contain" draggable={false} />
        ) : (
          <div className="flex h-24 w-20 items-center justify-center rounded-lg border border-dashed border-slate-600 text-2xl text-slate-500">
            {asset.kind === 'terrain' ? '◇' : '⚡'}
          </div>
        )}
        <span
          className={`absolute left-2 top-2 rounded px-1.5 py-0.5 text-[11px] ${KIND_CLASS[asset.kind]}`}
        >
          {kindLabel(asset.kind)}
        </span>
        <span className="absolute right-2 top-2 rounded bg-slate-900/85 px-1.5 py-0.5 text-[11px] text-slate-300">
          {status}
        </span>
        {showUpdate ? (
          <span className="absolute bottom-2 right-2 rounded bg-amber-900/90 px-1.5 py-0.5 text-[11px] text-amber-200">
            可更新 v{asset.latestPublishedVersion}
          </span>
        ) : null}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1 px-3 py-2.5">
        <div className="truncate text-sm font-medium text-slate-100" title={asset.name}>
          {asset.name}
        </div>
        <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
          <span className="truncate">{asset.author || '未知作者'}</span>
          <span className="shrink-0">v{asset.version}</span>
        </div>
        <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
          <span className="truncate">最近更新 {formatEditTime(asset.updatedAt)}</span>
          {typeof heat === 'number' ? (
            <span className="shrink-0">热度 {heat}</span>
          ) : asset.hasPublished ? (
            <span className="shrink-0">引用 {asset.referenceCount}</span>
          ) : null}
        </div>
        {asset.tags.length > 0 ? (
          <div className="mt-0.5 flex flex-wrap gap-1">
            {asset.tags.slice(0, 3).map((tag) => (
              <span key={tag} className="rounded bg-slate-700/80 px-1.5 py-0.5 text-[10px] text-slate-300">
                {tag}
              </span>
            ))}
          </div>
        ) : null}
      </div>
    </button>
  );
}
