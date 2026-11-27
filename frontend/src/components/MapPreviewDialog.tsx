import { useEffect, useState } from 'react';
import type { MapPreview } from '@dl/shared';
import { Dialog } from './Dialog';
import HexMapPreview from './HexMapPreview';
import { formatEditTime, type GalleryMapMeta } from './MapCard';

interface Props {
  meta: GalleryMapMeta;
  loadPreview: (id: string) => Promise<MapPreview>;
  onClose: () => void;
  actions: React.ReactNode;
  showLikes?: boolean;
  /** 创意工坊：统一显示热度值 */
  heat?: number;
}

export function MapPreviewDialog({
  meta,
  loadPreview,
  onClose,
  actions,
  showLikes,
  heat,
}: Props) {
  const [preview, setPreview] = useState<MapPreview | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    loadPreview(meta.id)
      .then((p) => alive && setPreview(p))
      .catch(() => alive && setError('预览加载失败'));
    return () => {
      alive = false;
    };
  }, [meta.id, loadPreview]);

  return (
    <Dialog
      ariaLabel={`地图预览：${meta.title}`}
      title={meta.title}
      width="3xl"
      onClose={onClose}
      meta={
        <>
          <span>{meta.author || '未知作者'}</span>
          <span>{meta.row}×{meta.column} · {meta.playerNum} 人</span>
          {meta.updatedAt ? <span>最近编辑 {formatEditTime(meta.updatedAt)}</span> : null}
          {typeof heat === 'number' ? (
            <span className="text-amber-300">热度 {heat}</span>
          ) : showLikes && typeof meta.likes === 'number' ? (
            <span className="text-rose-300">♥ {meta.likes}</span>
          ) : null}
        </>
      }
      footer={actions}
    >
      {preview ? (
        <HexMapPreview
          battlefield={preview.battlefield}
          row={preview.row}
          column={preview.column}
          height={420}
        />
      ) : (
        <div className="flex h-64 items-center justify-center text-sm text-slate-500">
          {error || '加载预览…'}
        </div>
      )}
      {meta.description ? (
        <p className="mt-3 whitespace-pre-wrap text-sm text-slate-300">{meta.description}</p>
      ) : null}
      {meta.tags.length > 0 ? (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {meta.tags.map((t) => (
            <span key={t} className="rounded bg-slate-700 px-2 py-0.5 text-[11px] text-slate-300">
              {t}
            </span>
          ))}
        </div>
      ) : null}
    </Dialog>
  );
}
