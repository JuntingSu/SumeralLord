// 顶栏：返回、宏切换、保存状态、问题胶囊、撤销、保存/发布。
import { useEffect, useRef, useState } from 'react';
import type { MacroCatalogEntry } from '../editor/model/macro-catalog';
import type { EditorIssue } from '../editor/model/types';
import { Icon } from './Icon';
import { famName } from './model/labels';
import { issueCounts } from './model/validation';
import type { MacroEditorApi } from './use-macro-editor';

export function TopBar({
  api,
  dirty,
  busy,
  issues,
  catalog,
  assetId,
  canUndo,
  onUndo,
  onBack,
  onToggleInfo,
  onSave,
  onPublish,
  onSwitch,
  onNew,
}: {
  api: MacroEditorApi;
  dirty: boolean;
  busy: boolean;
  issues: EditorIssue[];
  catalog: MacroCatalogEntry[];
  assetId: string | null;
  canUndo: boolean;
  onUndo: () => void;
  onBack: () => void;
  onToggleInfo: () => void;
  onSave: () => void;
  onPublish: () => void;
  onSwitch: (assetId: string) => void;
  onNew: () => void;
}) {
  const [menu, setMenu] = useState<{ left: number; top: number } | null>(null);
  const switchRef = useRef<HTMLButtonElement | null>(null);
  const counts = issueCounts(issues);
  const pillClass = counts.errors > 0 ? 'has-error' : counts.warnings > 0 ? 'has-warn' : 'ok';
  const pillText =
    counts.errors > 0
      ? `${counts.errors} 个错误`
      : counts.warnings > 0
        ? `${counts.warnings} 个警告`
        : '校验通过';

  return (
    <header className="top" data-component="TopBar">
      <button type="button" className="icon-btn" aria-label="返回素材库" title="返回" onClick={onBack}>
        <Icon name="back" size={16} />
      </button>
      <div className="brand">
        <span className="brand-mark" aria-hidden="true"><Icon name="layers" size={15} /></span>
        <span className="brand-name">数字领主</span>
      </div>
      <span className="top-sep" aria-hidden="true" />
      <div className="crumbs" aria-label="当前位置">
        <span>素材库</span><span className="sep">/</span><span>触发器宏</span><span className="sep">/</span>
      </div>

      <button
        ref={switchRef}
        type="button"
        className="macro-switch"
        aria-haspopup="dialog"
        aria-label="切换宏"
        onClick={() => {
          const rect = switchRef.current?.getBoundingClientRect();
          if (!rect) return;
          setMenu({ left: Math.max(8, rect.left), top: rect.bottom + 6 });
        }}
      >
        <span className="fam-pill" data-family={api.meta.family}>
          <Icon name={api.meta.family} size={11} />
          {famName(api.meta.family)}宏
        </span>
        <span className="ms-name">{api.meta.display.label || '未命名宏'}</span>
        <span className="chev"><Icon name="chev" size={13} /></span>
      </button>

      <span className="spacer" />
      <div className={`save-state${dirty ? ' dirty' : ''}`}>
        <span className="dot" aria-hidden="true" />
        {busy ? '保存中…' : dirty ? '有未保存修改' : '已保存'}
      </div>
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
        onClick={() =>
          document.querySelector('.validation-sec')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
        }
      >
        <Icon name={counts.errors > 0 ? 'warn' : counts.warnings > 0 ? 'info' : 'check'} size={13} />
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
      <button type="button" className="icon-btn info-toggle" aria-label="基础信息" title="基础信息" onClick={onToggleInfo}>
        <Icon name="panel" size={15} />
      </button>
      {menu && (
        <MacroMenu
          left={menu.left}
          top={menu.top}
          current={assetId}
          entries={catalog}
          onSwitch={onSwitch}
          onNew={onNew}
          onClose={() => setMenu(null)}
        />
      )}
    </header>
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
  entries: MacroCatalogEntry[];
  onSwitch: (assetId: string) => void;
  onNew: () => void;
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
    <div
      ref={ref}
      className="pop macro-menu"
      style={{ left, top }}
      role="dialog"
      onMouseDown={(event) => event.stopPropagation()}
    >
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
            <span className="mi-ic" data-family={entry.family ?? 'effect'}>
              <Icon name={entry.family ?? 'effect'} size={13} />
            </span>
            <span className="mi-main">
              <span className="mi-name">{entry.label}</span>
              <span className="mi-meta">v{entry.version} · {entry.family ? famName(entry.family) : '宏'}</span>
            </span>
            {entry.assetId === current && <Icon name="check" size={13} />}
          </button>
        ))}
        <div className="pop-sep" />
        <button type="button" className="pop-item" onClick={() => { onNew(); onClose(); }}>
          <Icon name="plus" size={12} />
          <span className="pi-main">新建宏</span>
        </button>
      </div>
    </div>
  );
}
