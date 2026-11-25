// 顶栏：品牌 / 面包屑 / 地图切换 / 同步 / 校验 / 撤销重做 / 文件菜单 / 保存 / 测试。
import { useState } from 'react';
import type { MapFileData } from '@dl/shared';
import type { WorkState } from '../store/editorStore';
import { Icon } from '../trigger/macro-editor/Icon';
import { useOutside, formatTime } from './ui';

interface Props {
  map: MapFileData | null;
  work: WorkState | null;
  dirty: boolean;
  saving: boolean;
  errors: number;
  warnings: number;
  canUndo: boolean;
  canRedo: boolean;
  mobile: boolean;
  onBack: () => void;
  onOpen: () => void;
  onNew: () => void;
  onExport: () => void;
  onSave: () => void;
  onTest: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onCheck: () => void;
  onSettings: () => void;
  onSize: () => void;
}

export function StudioTopBar({
  map,
  work,
  dirty,
  saving,
  errors,
  warnings,
  canUndo,
  canRedo,
  mobile,
  onBack,
  onOpen,
  onNew,
  onExport,
  onSave,
  onTest,
  onUndo,
  onRedo,
  onCheck,
  onSettings,
  onSize,
}: Props) {
  const [fileOpen, setFileOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const fileRef = useOutside<HTMLDivElement>(() => setFileOpen(false), fileOpen);
  const moreRef = useOutside<HTMLDivElement>(() => setMoreOpen(false), moreOpen);

  const syncText = work
    ? saving
      ? '保存中…'
      : dirty
        ? '有未同步更改'
        : `已同步${work.lastSyncedAt ? ` ${formatTime(work.lastSyncedAt)}` : ''}`
    : dirty
      ? '有未保存的更改'
      : '未保存到作品';
  const issueText = errors
    ? `${errors} 错误${warnings ? ` · ${warnings} 警告` : ''}`
    : warnings
      ? `${warnings} 警告`
      : '校验通过';
  const issueClass = errors ? 'has-error' : warnings ? 'has-warn' : 'ok';

  if (mobile) {
    return (
      <header className="top nle-top nle-top-mobile">
        <button type="button" className="icon-btn" aria-label="返回我的作品" onClick={onBack}>
          <Icon name="back" size={16} />
        </button>
        <div className="nle-mobile-title">
          <b>{map?.title || '未命名地图'}</b>
          <span className={`save-state${dirty ? ' dirty' : ''}${work ? '' : ' is-none'}`}>
            <span className="dot" />
            {work
              ? saving
                ? '保存中'
                : dirty
                  ? '未同步'
                  : '已同步'
              : dirty
                ? '有未保存更改'
                : '未保存到作品'}
          </span>
        </div>
        <span className="spacer" />
        <button
          type="button"
          className={`issue-pill ${issueClass}`}
          aria-label={issueText}
          onClick={onCheck}
        >
          <Icon name={errors || warnings ? 'warn' : 'check'} size={14} />
        </button>
        <button type="button" className="icon-btn" aria-label="保存作品" title="保存到我的作品" disabled={saving} onClick={onSave}>
          <Icon name="save" size={16} />
        </button>
        <div className="nle-menu-wrap" ref={moreRef}>
          <button
            type="button"
            className="icon-btn"
            aria-label="更多"
            onClick={() => setMoreOpen((open) => !open)}
          >
            <Icon name="more" size={16} />
          </button>
          {moreOpen ? (
            <div className="nle-menu nle-menu-right" role="menu">
              <button type="button" role="menuitem" onClick={() => { setMoreOpen(false); onNew(); }}>
                <Icon name="plus" size={13} />新建地图
              </button>
              <button type="button" role="menuitem" onClick={() => { setMoreOpen(false); onOpen(); }}>
                <Icon name="folder" size={13} />打开 / 导入
              </button>
              <button type="button" role="menuitem" onClick={() => { setMoreOpen(false); onSave(); }}>
                <Icon name="save" size={13} />保存作品
              </button>
              <button type="button" role="menuitem" onClick={() => { setMoreOpen(false); onExport(); }}>
                <Icon name="download" size={13} />导出 JSON
              </button>
              <div className="nle-menu-sep" />
              <button type="button" role="menuitem" onClick={() => { setMoreOpen(false); onTest(); }}>
                <Icon name="spark" size={13} />测试
              </button>
              <div className="nle-menu-sep" />
              <button type="button" role="menuitem" onClick={() => { setMoreOpen(false); onSettings(); }}>
                <Icon name="panel" size={13} />地图设置
              </button>
              <button type="button" role="menuitem" onClick={() => { setMoreOpen(false); onSize(); }}>
                <Icon name="ruler" size={13} />画布尺寸
              </button>
            </div>
          ) : null}
        </div>
      </header>
    );
  }

  return (
    <header className="top nle-top">
      <button type="button" className="icon-btn" title="返回我的作品" aria-label="返回我的作品" onClick={onBack}>
        <Icon name="back" size={16} />
      </button>
      <div className="brand">
        <span className="brand-mark" aria-hidden="true">
          <Icon name="hex" size={15} />
        </span>
        <span className="brand-name">数字领主</span>
      </div>
      <span className="top-sep" aria-hidden="true" />
      <div className="crumbs" aria-label="当前位置">
        <span>我的作品</span>
        <span className="sep">/</span>
        <span>地图</span>
      </div>
      <button type="button" className="nle-map-switch" title="切换 / 打开地图" onClick={onOpen}>
        <span className="nle-map-pill">
          <Icon name="map" size={10} />
          地图
        </span>
        <span className="ms-name">{map?.title || '未命名地图'}</span>
        <Icon name="chev" size={12} className="nle-map-chev" />
      </button>

      <span className="spacer" />

      <div className={`save-state nle-sync${dirty ? ' dirty' : ''}${work ? '' : ' is-none'}`} title={syncText}>
        <span className="dot" />
        <span className="nle-sync-text">{syncText}</span>
      </div>
      <span className="nle-count-chip mono">
        {map?.row ?? 0}×{map?.column ?? 0} · {map?.player_num ?? 0} 势力 · {map?.triggers?.length ?? 0} 触发
      </span>
      <button type="button" className={`issue-pill ${issueClass}`} title={`${issueText}，点击查看检查器`} onClick={onCheck}>
        <Icon name={errors || warnings ? 'warn' : 'check'} size={13} />
        <span>{issueText}</span>
      </button>

      <div className="nle-undo-group" role="group" aria-label="撤销与重做">
        <button type="button" className="icon-btn" title="撤销 (Ctrl+Z)" aria-label="撤销" disabled={!canUndo} onClick={onUndo}>
          <Icon name="undo" size={15} />
        </button>
        <button type="button" className="icon-btn" title="重做 (Ctrl+Y)" aria-label="重做" disabled={!canRedo} onClick={onRedo}>
          <Icon name="redo" size={15} />
        </button>
      </div>

      <div className="nle-menu-wrap" ref={fileRef}>
        <button
          type="button"
          className="btn"
          aria-haspopup="menu"
          aria-expanded={fileOpen}
          onClick={() => setFileOpen((open) => !open)}
        >
          <Icon name="file" size={13} />
          <span className="lbl">文件</span>
          <Icon name="chev" size={11} />
        </button>
        {fileOpen ? (
          <div className="nle-menu" role="menu">
            <button type="button" role="menuitem" onClick={() => { setFileOpen(false); onNew(); }}>
              <Icon name="plus" size={13} />新建地图…
              <span className="nle-menu-key">随机 / 对称</span>
            </button>
            <button type="button" role="menuitem" onClick={() => { setFileOpen(false); onOpen(); }}>
              <Icon name="folder" size={13} />打开…
              <span className="nle-menu-key">作品 / 服务器 / 本地</span>
            </button>
            <div className="nle-menu-sep" />
            <button type="button" role="menuitem" onClick={() => { setFileOpen(false); onExport(); }}>
              <Icon name="download" size={13} />导出 JSON
            </button>
          </div>
        ) : null}
      </div>

      <button type="button" className="btn primary" disabled={saving || !map} onClick={onSave}>
        <Icon name="save" size={13} />
        <span className="lbl">{work ? '保存' : '保存作品'}</span>
      </button>

      <button
        type="button"
        className="btn"
        disabled={!map}
        title="进入 PVE 测试，返回时把地图带回编辑器"
        onClick={onTest}
      >
        <Icon name="spark" size={13} />
        <span className="lbl">测试</span>
      </button>
    </header>
  );
}
