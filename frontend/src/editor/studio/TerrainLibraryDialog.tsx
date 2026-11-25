// 地形库：从个人 / 订阅地形里挑一个版本引用到当前地图。
import { useEffect, useMemo, useState } from 'react';
import type { AssetListResult, AssetMeta, AssetScope } from '@dl/shared';
import { listAssets } from '../../api/assets';
import { Icon } from '../trigger/macro-editor/Icon';
import { Modal, EmptyState } from './ui';

const PAGE_SIZE = 12;

export function TerrainLibraryDialog({
  importedIds,
  onClose,
  onPick,
}: {
  importedIds: ReadonlySet<string>;
  onClose: () => void;
  onPick: (asset: AssetMeta) => void;
}) {
  const [scope, setScope] = useState<AssetScope>('mine');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<AssetListResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => setPage(1), [scope, search]);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError('');
    const timer = window.setTimeout(() => {
      listAssets({ scope, kind: 'terrain', search: search.trim() || undefined, page, pageSize: PAGE_SIZE })
        .then((result) => {
          if (alive) setData(result);
        })
        .catch((err: unknown) => {
          if (!alive) return;
          setData(null);
          setError(err instanceof Error ? err.message : '地形列表加载失败');
        })
        .finally(() => {
          if (alive) setLoading(false);
        });
    }, 180);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [page, scope, search]);

  const totalPages = useMemo(() => Math.max(1, Math.ceil((data?.total ?? 0) / PAGE_SIZE)), [data?.total]);
  const list = data?.assetList ?? [];

  return (
    <Modal
      title="地形库"
      subtitle="地图只钉住素材版本；引用后地形槽位从 64 起连续编号。"
      onClose={onClose}
      size="lg"
      footer={
        <div className="nle-lib-foot">
          <span className="mono">共 {data?.total ?? 0} 个地形</span>
          <span className="spacer" />
          <button type="button" className="btn sm" disabled={page <= 1} onClick={() => setPage((value) => value - 1)}>
            上一页
          </button>
          <span className="mono nle-page-num">
            {page} / {totalPages}
          </span>
          <button
            type="button"
            className="btn sm"
            disabled={page >= totalPages}
            onClick={() => setPage((value) => value + 1)}
          >
            下一页
          </button>
        </div>
      }
    >
      <div className="nle-lib-tools">
        <div className="seg">
          {(['mine', 'subscribed'] as const).map((value) => (
            <button
              key={value}
              type="button"
              className={scope === value ? 'on' : ''}
              onClick={() => setScope(value)}
            >
              {value === 'mine' ? '我的地形' : '订阅地形'}
            </button>
          ))}
        </div>
        <div className="nle-search">
          <Icon name="search" size={13} />
          <input
            className="inp"
            placeholder="搜索名称 / 作者 / 标签"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
      </div>

      {error ? <p className="nle-form-error">{error}</p> : null}
      {loading && list.length === 0 ? <p className="nle-loading">加载中…</p> : null}

      {!loading && !error && list.length === 0 ? (
        <EmptyState
          icon={<Icon name="terrain" size={22} />}
          title={scope === 'mine' ? '还没有自己的地形' : '还没有订阅地形'}
          text={scope === 'mine' ? '先去地形编辑器创建一个，再回到地图里引用。' : '去社区素材库订阅别人的地形。'}
        />
      ) : (
        <div className="nle-lib-grid">
          {list.map((asset) => {
            const imported = importedIds.has(asset.id);
            const image = asset.previewUrl ?? asset.iconUrl;
            return (
              <div className={`nle-lib-card${imported ? ' is-imported' : ''}`} key={asset.id}>
                <div className="nle-lib-thumb">
                  {image ? <img src={image} alt="" draggable={false} /> : <Icon name="terrain" size={22} />}
                </div>
                <div className="nle-lib-info">
                  <b title={asset.name}>{asset.name}</b>
                  <span>
                    {asset.author} · v{asset.version}
                    {!asset.published ? ' · 未发布' : ''}
                  </span>
                </div>
                <button
                  type="button"
                  className={`btn sm${imported ? '' : ' primary'}`}
                  disabled={imported}
                  onClick={() => onPick(asset)}
                >
                  {imported ? '已引用' : '导入'}
                </button>
              </div>
            );
          })}
        </div>
      )}
    </Modal>
  );
}
