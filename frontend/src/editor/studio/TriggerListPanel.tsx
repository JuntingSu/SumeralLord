// 剧本模式左栏：触发器文件夹树、新建、拖拽排序。
import { useEffect, useMemo, useRef, useState } from 'react';
import { isTriggerMacroInstance } from '@dl/shared';
import { useEditorStore } from '../store/editorStore';
import { useMapTriggerSession } from '../trigger/editor/state/map-session';
import { Icon } from '../trigger/macro-editor/Icon';
import { useOutside, EmptyState } from './ui';
import { ComboImportDialog } from './ComboImportDialog';
import type { ConfirmRequest } from './Inspector';

interface FolderModel {
  id: string;
  name: string;
  collapsed: boolean;
  parentId: string | null;
}

function folderOf(folderTriggers: Record<string, string[]>, triggerId: string): string | null {
  for (const [folderId, ids] of Object.entries(folderTriggers)) {
    if (ids.includes(triggerId)) return folderId;
  }
  return null;
}

export function TriggerListPanel({
  confirm,
  setStatus,
}: {
  confirm: (request: ConfirmRequest) => void;
  setStatus: (text: string, kind?: 'ok' | 'error') => void;
}) {
  const map = useEditorStore((state) => state.map);
  const mapVersion = useEditorStore((state) => state.mapVersion);
  const version = useMapTriggerSession((state) => state.version);
  const folders = useMapTriggerSession((state) => state.folders);
  const folderTriggers = useMapTriggerSession((state) => state.folderTriggers);
  const editing = useMapTriggerSession((state) => state.editing);
  const hint = useMapTriggerSession((state) => state.hint);
  const hintError = useMapTriggerSession((state) => state.hintError);
  const initForMap = useMapTriggerSession((state) => state.initForMap);
  const startNewTrigger = useMapTriggerSession((state) => state.startNewTrigger);
  const startEditTrigger = useMapTriggerSession((state) => state.startEditTrigger);
  const cancelEdit = useMapTriggerSession((state) => state.cancelEdit);
  const deleteTrigger = useMapTriggerSession((state) => state.deleteTrigger);
  const renameTrigger = useMapTriggerSession((state) => state.renameTrigger);
  const setPriority = useMapTriggerSession((state) => state.setPriority);
  const addFolder = useMapTriggerSession((state) => state.addFolder);
  const deleteFolder = useMapTriggerSession((state) => state.deleteFolder);
  const renameFolder = useMapTriggerSession((state) => state.renameFolder);
  const toggleFolder = useMapTriggerSession((state) => state.toggleFolder);
  const moveTriggerToFolder = useMapTriggerSession((state) => state.moveTriggerToFolder);
  const moveTriggerToTrigger = useMapTriggerSession((state) => state.moveTriggerToTrigger);
  const setHint = useMapTriggerSession((state) => state.setHint);

  const [query, setQuery] = useState('');
  const [newId, setNewId] = useState('');
  const [renaming, setRenaming] = useState<{ kind: 'folder' | 'trigger'; id: string; value: string } | null>(null);
  const [dragOver, setDragOver] = useState<{ type: 'folder' | 'trigger'; id: string; before?: boolean } | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  /** `+` 菜单：新建触发器 / 新建文件夹 / 导入组合宏 三选一 */
  const [newMode, setNewMode] = useState<'menu' | 'trigger'>('menu');
  const [importOpen, setImportOpen] = useState(false);
  const dragRef = useRef<string | null>(null);
  const renameRef = useRef<HTMLInputElement>(null);
  const newRef = useOutside<HTMLDivElement>(() => setNewOpen(false), newOpen);

  useEffect(() => {
    if (map) initForMap();
  }, [map, initForMap, mapVersion]);

  useEffect(() => {
    if (renaming) renameRef.current?.focus();
  }, [renaming]);

  const triggers = useMemo(() => map?.triggers ?? [], [map, mapVersion, version]);
  const triggerById = useMemo(() => new Map(triggers.map((trigger) => [trigger.id, trigger])), [triggers]);
  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return triggers;
    return triggers.filter((trigger) => trigger.id.toLowerCase().includes(q));
  }, [query, triggers]);
  const visibleIds = useMemo(() => new Set(list.map((trigger) => trigger.id)), [list]);

  if (!map) return null;

  const defaultId = (() => {
    const used = new Set(triggers.map((trigger) => trigger.id));
    if (editing?.isNew) used.add(editing.id);
    let n = triggers.length + 1;
    let id = '';
    do {
      id = `trigger_${String(n).padStart(3, '0')}`;
      n += 1;
    } while (used.has(id));
    return id;
  })();

  const create = (folderId: string | null): void => {
    const id = (newId.trim() || defaultId).trim();
    if (!id) return;
    if (id.length > 64 || id === 'any') {
      setHint('触发器 id 不能为空、不能超过 64 字符、不能为 any', true);
      return;
    }
    if (triggers.some((trigger) => trigger.id === id) || editing?.id === id) {
      setHint(`触发器「${id}」已存在`, true);
      return;
    }
    startNewTrigger(folderId, id);
    setNewId('');
    setNewOpen(false);
    setStatus(`正在新建触发器 ${id}`);
  };

  const finishRename = (): void => {
    if (!renaming) return;
    const value = renaming.value.trim();
    if (!value) {
      setRenaming(null);
      return;
    }
    if (renaming.kind === 'folder') {
      renameFolder(renaming.id, value);
    } else if (value !== renaming.id) {
      const ok = renameTrigger(renaming.id, value);
      if (!ok) return;
    }
    setRenaming(null);
  };

  const askDeleteTrigger = (id: string): void => {
    confirm({
      title: '删除触发器',
      body: `删除触发器「${id}」后无法从地图里恢复（可用 Ctrl+Z 撤销上一步编辑）。`,
      confirmLabel: '删除触发器',
      danger: true,
      onConfirm: () => {
        deleteTrigger(id);
        setStatus(`已删除触发器 ${id}`);
      },
    });
  };

  const renderTrigger = (id: string): JSX.Element | null => {
    const trigger = triggerById.get(id);
    const isDraft = editing?.isNew && editing.id === id;
    if (!trigger && !isDraft) return null;
    if (query && !visibleIds.has(id) && !isDraft) return null;
    const combo = trigger && isTriggerMacroInstance(trigger) ? trigger : null;
    const priority =
      isDraft ? editing?.priority ?? 0 : trigger && !isTriggerMacroInstance(trigger) ? trigger.priority ?? 0 : 0;
    const selected = editing?.id === id;
    const isRenaming = renaming?.kind === 'trigger' && renaming.id === id;
    return (
      <div
        key={id}
        className={`nle-trigger${selected ? ' is-selected' : ''}${
          dragOver?.type === 'trigger' && dragOver.id === id ? (dragOver.before ? ' drop-before' : ' drop-after') : ''
        }`}
        draggable={!isRenaming}
        onDragStart={(event) => {
          dragRef.current = id;
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData('application/x-nle-trigger', id);
        }}
        onDragEnd={() => {
          dragRef.current = null;
          setDragOver(null);
        }}
        onDragOver={(event) => {
          if (!dragRef.current) return;
          event.preventDefault();
          event.stopPropagation();
          const rect = event.currentTarget.getBoundingClientRect();
          setDragOver({ type: 'trigger', id, before: event.clientY < rect.top + rect.height / 2 });
        }}
        onDragLeave={() => setDragOver(null)}
        onDrop={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setDragOver(null);
          const dragged = event.dataTransfer.getData('application/x-nle-trigger') || dragRef.current;
          dragRef.current = null;
          if (!dragged || dragged === id) return;
          const folderId = folderOf(folderTriggers, id);
          if (!folderId) return;
          const rect = event.currentTarget.getBoundingClientRect();
          moveTriggerToTrigger(dragged, folderId, id, event.clientY < rect.top + rect.height / 2);
        }}
        onClick={() => startEditTrigger(id)}
      >
        <span className="nle-trigger-grip" aria-hidden="true">
          <Icon name="grip" size={12} />
        </span>
        {isRenaming ? (
          <input
            ref={renameRef}
            className="inp nle-inline-input"
            value={renaming.value}
            onClick={(event) => event.stopPropagation()}
            onChange={(event) => setRenaming({ ...renaming, value: event.target.value })}
            onKeyDown={(event) => {
              if (event.key === 'Enter') finishRename();
              if (event.key === 'Escape') setRenaming(null);
            }}
            onBlur={finishRename}
          />
        ) : (
          <span className="nle-trigger-id mono" title={id}>
            {id}
          </span>
        )}
        {isDraft ? <span className="nle-badge">编辑中</span> : null}
        {combo ? (
          <span className="nle-badge nle-badge-combo" title={`组合宏 ${combo.macroId}@${combo.version}`}>
            组合
          </span>
        ) : null}
        <span className="spacer" />
        {combo ? (
          <span className="nle-trigger-priority mono" title="优先级由组合内部触发器各自声明">
            {combo.macroId}@{combo.version}
          </span>
        ) : (
          <label className="nle-trigger-priority" onClick={(event) => event.stopPropagation()}>
            优先级
            <input
              className="inp mono"
              type="number"
              step={1}
              value={Number.isInteger(priority) ? priority : 0}
              onChange={(event) => setPriority(id, Math.round(Number(event.target.value) || 0))}
            />
          </label>
        )}
        <span className="nle-trigger-actions">
          <button
            type="button"
            className="icon-btn"
            title="重命名"
            aria-label="重命名触发器"
            onClick={(event) => {
              event.stopPropagation();
              setRenaming({ kind: 'trigger', id, value: id });
            }}
          >
            <Icon name="edit" size={12} />
          </button>
          <button
            type="button"
            className="icon-btn nle-danger-hover"
            title="删除"
            aria-label="删除触发器"
            onClick={(event) => {
              event.stopPropagation();
              askDeleteTrigger(id);
            }}
          >
            <Icon name="trash" size={12} />
          </button>
        </span>
      </div>
    );
  };

  const renderFolder = (folder: FolderModel): JSX.Element => {
    const children = folders.filter((entry) => entry.parentId === folder.id);
    const ids = [...(folderTriggers[folder.id] ?? [])];
    if (editing?.isNew && editing.folderId === folder.id && !ids.includes(editing.id)) ids.push(editing.id);
    const visible = ids.filter((id) => !query || visibleIds.has(id) || (editing?.isNew && editing.id === id));
    const childFolders = query ? children.filter((child) => hasMatch(child)) : children;
    if (query && visible.length === 0 && childFolders.length === 0) return <div key={folder.id} />;
    const collapsed = folder.collapsed && !query;
    const isRenaming = renaming?.kind === 'folder' && renaming.id === folder.id;
    return (
      <div key={folder.id} className="nle-folder-block">
        <div
          className={`nle-folder${dragOver?.type === 'folder' && dragOver.id === folder.id ? ' is-over' : ''}`}
          onDragOver={(event) => {
            if (!dragRef.current) return;
            event.preventDefault();
            setDragOver({ type: 'folder', id: folder.id });
          }}
          onDragLeave={() => setDragOver(null)}
          onDrop={(event) => {
            event.preventDefault();
            setDragOver(null);
            const dragged = event.dataTransfer.getData('application/x-nle-trigger') || dragRef.current;
            dragRef.current = null;
            if (dragged) moveTriggerToFolder(dragged, folder.id);
          }}
        >
          <button type="button" className="nle-folder-toggle" aria-label={collapsed ? '展开' : '折叠'} onClick={() => toggleFolder(folder.id)}>
            <Icon name="chev" size={12} className={collapsed ? 'nle-chev-right' : ''} />
          </button>
          <Icon name="folder" size={13} className="nle-folder-icon" />
          {isRenaming ? (
            <input
              ref={renameRef}
              className="inp nle-inline-input"
              value={renaming.value}
              onChange={(event) => setRenaming({ ...renaming, value: event.target.value })}
              onKeyDown={(event) => {
                if (event.key === 'Enter') finishRename();
                if (event.key === 'Escape') setRenaming(null);
              }}
              onBlur={finishRename}
            />
          ) : (
            <span
              className="nle-folder-name"
              title="双击重命名"
              onDoubleClick={() => setRenaming({ kind: 'folder', id: folder.id, value: folder.name })}
            >
              {folder.name}
            </span>
          )}
          <span className="nle-folder-count mono">{ids.length}</span>
          <span className="nle-folder-actions">
            <button
              type="button"
              className="icon-btn"
              title="在此文件夹新建触发器"
              aria-label="新建触发器"
              onClick={() => create(folder.id)}
            >
              <Icon name="plus" size={12} />
            </button>
            <button
              type="button"
              className="icon-btn"
              title="新建子文件夹"
              aria-label="新建子文件夹"
              onClick={() => addFolder(folder.id)}
            >
              <Icon name="folder" size={12} />
            </button>
            <button
              type="button"
              className="icon-btn nle-danger-hover"
              title="删除文件夹"
              aria-label="删除文件夹"
              onClick={() =>
                confirm({
                  title: '删除文件夹',
                  body: `删除文件夹「${folder.name}」？其中内容会移动到上一级，不会删除触发器。`,
                  confirmLabel: '删除文件夹',
                  danger: true,
                  onConfirm: () => deleteFolder(folder.id),
                })
              }
            >
              <Icon name="trash" size={12} />
            </button>
          </span>
        </div>
        {collapsed ? null : (
          <div
            className="nle-folder-children"
            onDragOver={(event) => {
              if (!dragRef.current) return;
              event.preventDefault();
              setDragOver({ type: 'folder', id: folder.id });
            }}
            onDrop={(event) => {
              event.preventDefault();
              setDragOver(null);
              const dragged = event.dataTransfer.getData('application/x-nle-trigger') || dragRef.current;
              dragRef.current = null;
              if (dragged) moveTriggerToFolder(dragged, folder.id);
            }}
          >
            {childFolders.map(renderFolder)}
            {visible.map(renderTrigger)}
            {visible.length === 0 && childFolders.length === 0 ? (
              <p className="nle-folder-empty">空文件夹 · 拖入触发器或点 +</p>
            ) : null}
          </div>
        )}
      </div>
    );
  };

  function hasMatch(folder: FolderModel): boolean {
    const ids = folderTriggers[folder.id] ?? [];
    if (ids.some((id) => visibleIds.has(id))) return true;
    return folders.filter((entry) => entry.parentId === folder.id).some(hasMatch);
  }

  const roots = folders.filter((folder) => !folder.parentId);

  return (
    <div className="nle-script-list">
      <div className="panel-head">
        <span className="panel-title">
          <span className="cn">剧本</span>
        </span>
        <span className="panel-count">{triggers.length}</span>
        <span className="spacer" />
        <button
          type="button"
          className="icon-btn"
          title="新建 / 导入"
          aria-label="新建或导入触发器"
          onClick={() => {
            setNewMode('menu');
            setNewOpen((open) => !open);
          }}
        >
          <Icon name="plus" size={15} />
        </button>
      </div>

      <div className="nle-script-tools">
        <div className="nle-search">
          <Icon name="search" size={13} />
          <input
            className="inp"
            placeholder="搜索触发器 id"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {query ? (
            <button type="button" className="icon-btn" aria-label="清空搜索" onClick={() => setQuery('')}>
              <Icon name="close" size={11} />
            </button>
          ) : null}
        </div>
      </div>

      {newOpen ? (
        <div className="nle-new-trigger" ref={newRef}>
          {newMode === 'menu' ? (
            <>
              <button
                type="button"
                className="btn sm primary"
                onClick={() => {
                  setNewMode('trigger');
                }}
              >
                <Icon name="plus" size={12} />新建触发器
              </button>
              <button
                type="button"
                className="btn sm"
                onClick={() => {
                  addFolder(roots[0]?.id ?? null);
                  setNewOpen(false);
                }}
              >
                <Icon name="folder" size={12} />新建文件夹
              </button>
              <button
                type="button"
                className="btn sm"
                onClick={() => {
                  setNewOpen(false);
                  setImportOpen(true);
                }}
              >
                <Icon name="effect" size={12} />导入组合宏…
              </button>
            </>
          ) : (
            <>
              <input
                id="trg-new-id"
                className="inp mono"
                value={newId}
                maxLength={64}
                placeholder={defaultId}
                onChange={(event) => setNewId(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') create(null);
                  if (event.key === 'Escape') setNewOpen(false);
                }}
              />
              <button type="button" id="btn-trg-create" className="btn sm primary" onClick={() => create(null)}>
                新建
              </button>
              <button type="button" className="btn sm" onClick={() => setNewMode('menu')}>
                返回
              </button>
            </>
          )}
        </div>
      ) : null}

      <div className="nle-script-scroll" id="trigger-list">
        {triggers.length === 0 && !editing ? (
          <EmptyState
            icon={<Icon name="effect" size={22} />}
            title="还没有触发器"
            text="地图触发器只在战役 / PVE 中执行。新建后可在右侧用「当 / 则」拼装事件。"
            action={
              <button type="button" className="btn sm" onClick={() => setNewOpen(true)}>
                <Icon name="plus" size={12} />新建触发器
              </button>
            }
          />
        ) : (
          roots.map(renderFolder)
        )}
      </div>

      <div className={`nle-script-foot${hintError ? ' is-error' : ''}`}>
        {hint || (editing ? `正在编辑 ${editing.id}` : '点击触发器开始编辑；拖拽可跨文件夹排序。')}
        {editing ? (
          <button type="button" className="icon-btn" title="取消编辑" aria-label="取消编辑" onClick={cancelEdit}>
            <Icon name="close" size={12} />
          </button>
        ) : null}
      </div>

      {importOpen ? (
        <ComboImportDialog folderId={null} onClose={() => setImportOpen(false)} />
      ) : null}
    </div>
  );
}
