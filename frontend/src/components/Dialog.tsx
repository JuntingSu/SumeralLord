// 通用弹窗外壳：遮罩 + 面板 + 标题栏 + 内容 + 底栏 + Esc 关闭。
// MapPreviewDialog / AssetDetailDialog / CommunityMapBrowser 三处逐字重复同一套结构。
import { useEffect, type ReactNode } from 'react';

export type DialogWidth = '2xl' | '3xl' | '5xl';

const WIDTH_CLASS: Record<DialogWidth, string> = {
  '2xl': 'max-w-2xl',
  '3xl': 'max-w-3xl',
  '5xl': 'max-w-5xl',
};

export interface DialogProps {
  /** 无障碍名称（role=dialog 的 aria-label） */
  ariaLabel: string;
  title: ReactNode;
  /** 标题下方的一行元信息（可选） */
  meta?: ReactNode;
  /** 标题右侧的额外徽标等（可选） */
  titleExtra?: ReactNode;
  children: ReactNode;
  /** 底栏；不传则不渲染底栏 */
  footer?: ReactNode;
  onClose: () => void;
  width?: DialogWidth;
  /** 内容区是否可滚动（默认是） */
  scrollBody?: boolean;
}

export function Dialog({
  ariaLabel,
  title,
  meta,
  titleExtra,
  children,
  footer,
  onClose,
  width = '3xl',
  scrollBody = true,
}: DialogProps) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel}
      onClick={onClose}
    >
      <div
        className={`flex max-h-[92vh] w-full ${WIDTH_CLASS[width]} flex-col overflow-hidden rounded-xl bg-slate-800 shadow-2xl`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 border-b border-slate-700 px-5 py-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="truncate text-lg font-semibold text-slate-100">{title}</h2>
              {titleExtra}
            </div>
            {meta ? (
              <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400">
                {meta}
              </div>
            ) : null}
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

        <div
          className={`min-h-0 flex-1 px-5 py-4 ${scrollBody ? 'overflow-y-auto' : 'overflow-hidden'}`}
        >
          {children}
        </div>

        {footer ? (
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-700 px-5 py-3">
            {footer}
          </div>
        ) : null}
      </div>
    </div>
  );
}
