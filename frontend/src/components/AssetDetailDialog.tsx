import { useEffect, useState } from 'react';
import type {
  AssetDetail,
  AssetMeta,
  TerrainConnectivity,
  TerrainLogic,
  TriggerAssetLogic,
} from '@dl/shared';
import { deriveMacroHoles, isTriggerMacroLogic } from '@dl/shared';
import { getAsset } from '../api/assets';
import { formatEditTime } from './MapCard';

const COMBO_KIND_LABEL: Record<string, string> = {
  condition: '条件组合',
  effect: '效果组合',
  value: '值组合',
};

function TriggerComboDetail({ logic }: { logic: TriggerAssetLogic }) {
  if (isTriggerMacroLogic(logic)) {
    const macro = logic.macro;
    const holes = deriveMacroHoles(macro).holes;
    return (
      <div className="space-y-2 text-xs">
        <div className="flex flex-wrap gap-x-3 gap-y-1 text-slate-400">
          <span>宏：{macro.id}</span>
          <span>
            {macro.kind === 'trigger' ? '触发器组合' : macro.kind === 'component' ? '单根宏' : '片段宏'}
          </span>
          {macro.kind !== 'trigger' && <span>{macro.family}</span>}
          <span>hole：{holes.length} 个</span>
        </div>
        {holes.length > 0 && (
          <ul className="space-y-1">
            {holes.map((hole) => (
              <li key={hole.name} className="rounded bg-slate-900/50 px-2 py-1">
                <span className="font-medium text-slate-100">{hole.name}</span>
                <span className="ml-2 text-slate-400">{hole.types.join(' | ')}</span>
              </li>
            ))}
          </ul>
        )}
        <p className="text-slate-500">显示：{macro.display.label}</p>
      </div>
    );
  }
  return (
    <div className="space-y-2 text-xs">
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-slate-400">
        <span>类型：{COMBO_KIND_LABEL[logic.combo_kind] ?? logic.combo_kind}</span>
        <span>组件名：{logic.component_name}</span>
        <span>对外参数：{logic.params.length} 个</span>
      </div>
      {logic.description ? (
        <p className="whitespace-pre-wrap text-slate-200">{logic.description}</p>
      ) : null}
      {logic.params.length ? (
        <ul className="space-y-1">
          {logic.params.map((param) => (
            <li
              key={param.id}
              className="flex flex-wrap items-center gap-2 rounded bg-slate-900/50 px-2 py-1"
            >
              <span className="font-medium text-slate-100">{param.name}</span>
              <span className="text-slate-400">{param.type}</span>
              {param.mapping?.length ? (
                <span className="text-slate-500">文本映射 {param.mapping.length} 项</span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-slate-500">该组合没有对外暴露参数。</p>
      )}
    </div>
  );
}

interface Props {
  asset: AssetMeta;
  onClose: () => void;
  actions: React.ReactNode;
  /** 创意工坊：统一显示热度值 */
  heat?: number;
}

const CONNECTIVITY_LABEL: Record<TerrainConnectivity, string> = {
  FULL_BREAK: '不可进入',
  HALF: '始终断电',
  NORMAL: '可以通电，也可以断电',
  FULL_LINK: '始终通电',
};

const INACTIVITY_KIND_LABEL: Record<string, string> = {
  plain: '平原',
  city: '据点',
  ocean: '海洋',
  mountain: '山地',
  void: '虚空',
  any: '任意',
};

function kindLabel(kind: AssetMeta['kind']): string {
  return kind === 'terrain' ? '地形' : '触发器组合';
}

function displayName(detail: AssetDetail | null, asset: AssetMeta): string {
  return detail?.name ?? asset.name;
}

export function AssetDetailDialog({ asset, onClose, actions, heat }: Props) {
  const [detail, setDetail] = useState<AssetDetail | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    setDetail(null);
    setError('');
    getAsset(asset.id)
      .then((d) => alive && setDetail(d))
      .catch(() => alive && setError('素材详情加载失败'));
    return () => {
      alive = false;
    };
  }, [asset.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const current = detail ?? asset;
  const logic = detail?.logic ?? null;
  const terrainLogic =
    logic && current.kind === 'terrain' ? (logic as TerrainLogic) : null;
  const comboLogic =
    logic && current.kind === 'trigger_combo' ? (logic as TriggerAssetLogic) : null;
  const icon = detail?.previewUrl ?? detail?.iconUrl ?? asset.previewUrl ?? asset.iconUrl;
  const color = terrainLogic?.style.color ?? null;
  const counterText = terrainLogic
    ? terrainLogic.counter >= 1_000_000_000
      ? '∞'
      : String(terrainLogic.counter)
    : '—';
  const inactivityText = terrainLogic
    ? [
        terrainLogic.inactivity.enter
          ? `进入失活：${INACTIVITY_KIND_LABEL[terrainLogic.inactivity.enter] ?? terrainLogic.inactivity.enter}`
          : null,
        terrainLogic.inactivity.contact
          ? `接触失活：${INACTIVITY_KIND_LABEL[terrainLogic.inactivity.contact] ?? terrainLogic.inactivity.contact}`
          : null,
      ]
        .filter(Boolean)
        .join('；') || '无'
    : '—';
  const likeText = terrainLogic?.like
    ? INACTIVITY_KIND_LABEL[terrainLogic.like] ?? terrainLogic.like
    : '无';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label={`素材详情：${displayName(detail, asset)}`}
      onClick={onClose}
    >
      <div
        className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl bg-slate-800 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 border-b border-slate-700 px-5 py-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="truncate text-lg font-semibold text-slate-100">
                {displayName(detail, asset)}
              </h2>
              <span className="shrink-0 rounded bg-slate-700 px-1.5 py-0.5 text-[11px] text-slate-300">
                {kindLabel(current.kind)}
              </span>
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400">
              <span>{current.author || '未知作者'}</span>
              <span>v{current.version}</span>
              <span>{current.published ? '已发布' : '未发布'}</span>
              <span>最近更新 {formatEditTime(current.updatedAt)}</span>
              {typeof heat === 'number' ? (
                <span>热度 {heat}</span>
              ) : current.hasPublished ? (
                <span>引用 {current.referenceCount}</span>
              ) : null}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 rounded bg-slate-700 px-2.5 py-1 text-sm text-slate-300 hover:bg-slate-600"
            aria-label="关闭"
          >
            ✕
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {error ? <div className="mb-3 rounded bg-red-900/50 px-3 py-2 text-sm text-red-200">{error}</div> : null}

          <div className="flex flex-col gap-4 sm:flex-row">
            <div className="flex h-40 w-full shrink-0 items-center justify-center rounded-lg bg-slate-900/60 sm:w-40">
              {icon ? (
                <img src={icon} alt="" className="h-36 w-32 object-contain" />
              ) : (
                <div
                  className="flex h-32 w-28 items-center justify-center rounded-lg border border-dashed border-slate-600 text-2xl"
                  style={color ? { backgroundColor: `${color}33`, color } : undefined}
                >
                  {current.kind === 'terrain' ? '◇' : '⚡'}
                </div>
              )}
            </div>

            <div className="min-w-0 flex-1">
              {terrainLogic ? (
                <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs">
                  <dt className="text-slate-400">连通性</dt>
                  <dd className="text-slate-200">{CONNECTIVITY_LABEL[terrainLogic.connectivity]}</dd>
                  <dt className="text-slate-400">据点性</dt>
                  <dd className="text-slate-200">{terrainLogic.is_stronghold ? '是' : '否'}</dd>
                  <dt className="text-slate-400">反击次数</dt>
                  <dd className="text-slate-200">{counterText}</dd>
                  <dt className="text-slate-400">失活性</dt>
                  <dd className="text-slate-200">{inactivityText}</dd>
                  <dt className="text-slate-400">失活等同</dt>
                  <dd className="text-slate-200">{likeText}</dd>
                  <dt className="text-slate-400">进入邻居</dt>
                  <dd className="text-slate-200">{terrainLogic.reach_in.length} 个</dd>
                  <dt className="text-slate-400">离开邻居</dt>
                  <dd className="text-slate-200">{terrainLogic.reach_out.length} 个</dd>
                  <dt className="text-slate-400">回退色</dt>
                  <dd className="flex items-center gap-1.5 text-slate-200">
                    <span
                      className="inline-block h-3 w-3 rounded border border-slate-600"
                      style={{ backgroundColor: terrainLogic.style.color }}
                    />
                    {terrainLogic.style.color}
                  </dd>
                </dl>
              ) : comboLogic ? (
                <TriggerComboDetail logic={comboLogic} />
              ) : (
                <p className="text-sm text-slate-400">
                  {current.kind === 'trigger_combo' ? '组合内容暂不可用。' : '素材内容暂不可用。'}
                </p>
              )}

              {current.tags.length > 0 ? (
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {current.tags.map((tag) => (
                    <span key={tag} className="rounded bg-slate-700 px-2 py-0.5 text-[11px] text-slate-300">
                      {tag}
                    </span>
                  ))}
                </div>
              ) : null}

              {current.subscribed ? (
                <p className="mt-3 text-xs text-slate-400">
                  已订阅 v{current.subscribedVersion}
                  {current.hasNewerVersion ? `，可更新到 v${current.latestPublishedVersion}` : ''}
                </p>
              ) : null}
            </div>
          </div>

          {detail && detail.versions.length > 0 ? (
            <div className="mt-4">
              <h3 className="mb-1.5 text-xs font-medium text-slate-400">版本记录</h3>
              <ul className="max-h-40 overflow-y-auto rounded border border-slate-700">
                {detail.versions.map((version) => (
                  <li
                    key={version.version}
                    className="flex items-center justify-between gap-3 border-b border-slate-700/60 px-3 py-1.5 text-xs last:border-b-0"
                  >
                    <span className="text-slate-300">
                      v{version.version} · {version.name}
                    </span>
                    <span className="flex items-center gap-3 text-slate-500">
                      <span>{version.published ? '已发布' : '未发布'}</span>
                      <span>{formatEditTime(version.updatedAt)}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-700 px-5 py-3">
          {actions}
        </div>
      </div>
    </div>
  );
}
