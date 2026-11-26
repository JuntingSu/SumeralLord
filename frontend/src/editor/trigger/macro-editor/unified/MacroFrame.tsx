// 统一宏编辑外壳：任何形态都是同一套顶栏 / 列 / 区域，差异只体现在内容与禁用态。
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { EditorIssue } from '../../editor/model/types';
import { Icon, IconSprite } from '../Icon';
import type { MacroMenuEntry, ToastState } from './chrome';
import '../../editor/ui/editor.css';
import '../../editor/pickers/builtin-inputs';
import '../macro-editor.css';
import './unified.css';

export type MacroKindView = 'trigger' | 'condition' | 'effect' | 'value';

const KIND_META: Record<MacroKindView, { label: string; icon: 'spark' | 'condition' | 'effect' | 'value' }> = {
  trigger: { label: '触发器组合', icon: 'spark' },
  condition: { label: '条件宏', icon: 'condition' },
  effect: { label: '效果宏', icon: 'effect' },
  value: { label: '值宏', icon: 'value' },
};

export function MacroFrame({
  kind,
  assetName,
  setAssetName,
  dirty,
  busy,
  issues,
  canUndo,
  onUndo,
  onBack,
  onSave,
  onPublish,
  onSwitch,
  onNew,
  catalog,
  currentAssetId,
  info,
  structure,
  body,
  side,
  toast,
  children,
}: {
  kind: MacroKindView;
  assetName: string;
  setAssetName: (name: string) => void;
  dirty: boolean;
  busy: boolean;
  issues: EditorIssue[];
  canUndo: boolean;
  onUndo: () => void;
  onBack: () => void;
  onSave: () => void;
  onPublish: () => void;
  onSwitch?: (assetId: string) => void;
  onNew?: () => void;
  catalog?: MacroMenuEntry[];
  currentAssetId?: string | null;
  /** 基础信息列；参数里的 close 用于收起该列 */
  info: (ctx: { close: () => void }) => ReactNode;
  /** 结构 + 触发器属性；组件宏传 null → 该列宽度为 0 */
  structure?: ReactNode;
  body: ReactNode;
  side: ReactNode;
  toast?: ToastState | null;
  children?: ReactNode;
}) {
  const [infoOpen, setInfoOpen] = useState(true);
  const [menu, setMenu] = useState<{ left: number; top: number } | null>(null);
  const switchRef = useRef<HTMLButtonElement | null>(null);
  const [narrow, setNarrow] = useState(false);
  const meta = KIND_META[kind];
  const errors = issues.filter((issue) => issue.severity === 'error').length;
  const warnings = issues.length - errors;

  useEffect(() => {
    const onResize = (): void => setNarrow(window.innerWidth < 1100);
    onResize();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const pillClass = errors > 0 ? 'has-error' : warnings > 0 ? 'has-warn' : 'ok';
  const pillText = errors > 0 ? `${errors} 个错误` : warnings > 0 ? `${warnings} 个警告` : '校验通过';

  return (
    <div
      className={`mxe-app u-app${infoOpen ? ' info-open' : ''}${structure ? ' has-structure' : ''}${narrow ? ' u-narrow' : ''}`}
      data-kind={kind}
    >
      <IconSprite />
      <header className="u-top">
        <button type="button" className="icon-btn" aria-label="返回素材库" title="返回" onClick={onBack}>
          <Icon name="back" size={16} />
        </button>
        <div className="brand">
          <span className="brand-mark" aria-hidden="true"><Icon name="layers" size={15} /></span>
          <span className="brand-name">数字领主</span>
        </div>
        <span className="top-sep" aria-hidden="true" />
        <div className="u-identity">
          <span className={`u-kind-pill u-kind-${kind}`}>
            <Icon name={meta.icon} size={11} />
            {meta.label}
          </span>
          <input
            className="u-name-inp"
            value={assetName}
            maxLength={32}
            aria-label="素材名称"
            onChange={(event) => setAssetName(event.target.value)}
          />
          {(onSwitch || onNew) && (
            <button
              ref={switchRef}
              type="button"
              className="icon-btn"
              aria-label="切换宏"
              aria-haspopup="dialog"
              title="切换宏"
              onClick={() => {
                if (!onSwitch && onNew) {
                  onNew();
                  return;
                }
                const rect = switchRef.current?.getBoundingClientRect();
                if (!rect) return;
                setMenu({ left: Math.max(8, rect.left - 40), top: rect.bottom + 6 });
              }}
            >
              <Icon name="chev" size={13} />
            </button>
          )}
        </div>
        <span className="spacer" />
        <span className={`save-state${dirty ? ' dirty' : ''}`}>
          <span className="dot" aria-hidden="true" />
          {busy ? '保存中…' : dirty ? '有未保存修改' : '已保存'}
        </span>
        <button
          type="button"
          className="icon-btn"
          aria-label="撤销"
          title={canUndo ? '撤销' : '没有可撤销的操作'}
          disabled={!canUndo}
          onClick={onUndo}
        >
          <Icon name="undo" size={15} />
        </button>
        <button
          type="button"
          className={`issue-pill ${pillClass}`}
          aria-label={`${pillText}，查看校验`}
          title="查看校验"
          onClick={() => {
            document.querySelector('.u-side .validation-sec')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
          }}
        >
          <Icon name={errors > 0 ? 'warn' : warnings > 0 ? 'info' : 'check'} size={13} />
          <span className="lbl">{pillText}</span>
        </button>
        <button type="button" className="btn" title="保存为资产新版本" disabled={busy} onClick={onSave}>
          <Icon name="save" size={13} />
          <span className="lbl">保存版本</span>
        </button>
        <button type="button" className="btn primary" title="保存并发布" disabled={busy} onClick={onPublish}>
          <Icon name="up" size={13} />
          <span className="lbl">发布</span>
        </button>
        <span className="top-sep" aria-hidden="true" />
        <button
          type="button"
          className={`icon-btn${infoOpen ? ' on' : ''}`}
          aria-label="基础信息"
          aria-pressed={infoOpen}
          title={infoOpen ? '收起基础信息' : '展开基础信息'}
          onClick={() => setInfoOpen((open) => !open)}
        >
          <Icon name="panel" size={15} />
        </button>
      </header>

      <div className="u-work">
        {infoOpen && info({ close: () => setInfoOpen(false) })}
        {structure !== undefined && structure !== null && structure}
        {body}
        <aside className="u-side">{side}</aside>
      </div>

      {menu && catalog && onSwitch && (
        <MacroMenu
          left={menu.left}
          top={menu.top}
          current={currentAssetId ?? null}
          entries={catalog}
          onSwitch={onSwitch}
          onNew={onNew}
          onClose={() => setMenu(null)}
        />
      )}
      <div
        className={`toast${toast ? ' on' : ''}${toast?.kind === 'error' ? ' error' : toast?.kind === 'warn' ? ' warn' : ''}`}
        role="status"
        aria-live="polite"
      >
        {toast && <Icon name={toast.kind === 'error' ? 'warn' : 'info'} size={13} />}
        {toast?.message}
      </div>
      {children}
    </div>
  );
}

function MacroMenu({
  left,
  top,
  current,
  entries,
  onSwitch,
  onNew,
  onClose,
}: {
  left: number;
  top: number;
  current: string | null;
  entries: MacroMenuEntry[];
  onSwitch: (assetId: string) => void;
  onNew?: () => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const onDown = (event: MouseEvent): void => {
      if (ref.current && !ref.current.contains(event.target as Node)) onClose();
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);
  return (
    <div ref={ref} className="pop macro-menu" style={{ left, top }} role="dialog" aria-label="我的宏">
      <div className="pop-head"><span className="cn">我的宏</span></div>
      <div className="pop-scroll">
        {entries.length === 0 && <div className="pop-empty">还没有已保存的宏。</div>}
        {entries.map((entry) => (
          <button
            key={entry.assetId}
            type="button"
            className={`macro-item${entry.assetId === current ? ' on' : ''}`}
            onClick={() => {
              onSwitch(entry.assetId);
              onClose();
            }}
          >
            <span className="mi-main">
              <span className="mi-name">{entry.label}</span>
              <span className="mi-meta">v{entry.version} · {entry.kindLabel}</span>
            </span>
            {entry.assetId === current && <Icon name="check" size={13} />}
          </button>
        ))}
        {onNew && (
          <>
            <div className="pop-sep" />
            <button type="button" className="pop-item" onClick={() => { onNew(); onClose(); }}>
              <Icon name="plus" size={12} />
              <span className="pi-main">新建宏</span>
            </button>
          </>
        )}
      </div>
    </div>
  );
}
