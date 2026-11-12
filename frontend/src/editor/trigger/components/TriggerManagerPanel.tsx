// 新触发器管理面板：文件夹树、触发器列表、拖拽排序。
import { useEffect, useMemo, useRef, useState } from 'react';
import { useEditorStore } from '../../store/editorStore';
import { useTriggerWorkspace } from '../v4/store';
import { TriggerDebugPanel } from './TriggerDebugPanel';

interface FolderModel {
  id: string;
  name: string;
  collapsed: boolean;
  parentId: string | null;
}

export function TriggerManagerPanel() {
  const map = useEditorStore((s) => s.map);
  const version = useTriggerWorkspace((s) => s.version);
  const folders = useTriggerWorkspace((s) => s.folders);
  const folderTriggers = useTriggerWorkspace((s) => s.folderTriggers);
  const editing = useTriggerWorkspace((s) => s.editing);
  const initForMap = useTriggerWorkspace((s) => s.initForMap);
  const startNewTrigger = useTriggerWorkspace((s) => s.startNewTrigger);
  const startEditTrigger = useTriggerWorkspace((s) => s.startEditTrigger);
  const deleteTrigger = useTriggerWorkspace((s) => s.deleteTrigger);
  const renameTrigger = useTriggerWorkspace((s) => s.renameTrigger);
  const setPriority = useTriggerWorkspace((s) => s.setPriority);
  const addFolder = useTriggerWorkspace((s) => s.addFolder);
  const deleteFolder = useTriggerWorkspace((s) => s.deleteFolder);
  const renameFolder = useTriggerWorkspace((s) => s.renameFolder);
  const toggleFolder = useTriggerWorkspace((s) => s.toggleFolder);
  const moveTriggerToFolder = useTriggerWorkspace((s) => s.moveTriggerToFolder);
  const moveTriggerToTrigger = useTriggerWorkspace((s) => s.moveTriggerToTrigger);
  const setCtxMenu = useTriggerWorkspace((s) => s.setCtxMenu);
  const setHint = useTriggerWorkspace((s) => s.setHint);
  const [newId, setNewId] = useState('');
  const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null);
  const [folderNameDraft, setFolderNameDraft] = useState('');
  const renamingRef = useRef<string | null>(null);
  const [dragOver, setDragOver] = useState<{ type: 'folder' | 'trigger'; id: string; before?: boolean } | null>(null);

  useEffect(() => {
    if (map) initForMap();
  }, [map, initForMap]);

  const defaultId = useMemo(() => {
    const used = new Set((map?.triggers || []).map((t) => t.id));
    if (editing?.isNew) used.add(editing.id);
    let n = (map?.triggers?.length ?? 0) + 1;
    let id = '';
    do {
      id = `trigger_${n >= 100 ? n : String(n).padStart(2, '0')}`;
      n += 1;
    } while (used.has(id));
    return id;
  }, [editing, map, version]);

  useEffect(() => {
    setNewId((cur) => (cur ? cur : defaultId));
  }, [defaultId]);

  if (!map) return null;

  const create = (folderId: string | null): void => {
    const id = (newId || defaultId).trim();
    if (!id) return;
    if (id.length > 64 || id === 'any') {
      setHint('触发器 id 不能为空、不能超过 64 字符、不能为 any', true);
      return;
    }
    if ((map.triggers || []).some((t) => t.id === id) || editing?.id === id) {
      setHint(`触发器「${id}」已存在`, true);
      return;
    }
    startNewTrigger(folderId, id);
    setNewId('');
  };

  const commitFolderRename = (folderId: string): void => {
    if (renamingRef.current !== folderId) return;
    renamingRef.current = null;
    const name = folderNameDraft.trim();
    setRenamingFolderId(null);
    setFolderNameDraft('');
    if (name) renameFolder(folderId, name);
  };

  const draftId = editing?.isNew ? editing.id : null;
  const triggerById = new Map((map.triggers || []).map((t) => [t.id, t]));

  const renderTrigger = (id: string): JSX.Element | null => {
    const trigger = triggerById.get(id);
    const isDraft = editing?.isNew && editing.id === id;
    if (!trigger && !isDraft) return null;
    const priority = isDraft ? editing?.priority ?? 0 : trigger?.priority ?? 0;
    return (
      <div
        key={id}
        className={`tws-trigger${editing?.id === id ? ' editing' : ''}${
          dragOver?.type === 'trigger' && dragOver.id === id
            ? dragOver.before
              ? ' drop-before'
              : ' drop-after'
            : ''
        }`}
        data-trigger-id={id}
        draggable
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('application/x-trigger-id', id);
        }}
        onDragEnd={() => setDragOver(null)}
        onDragOver={(e) => {
          e.preventDefault();
          e.stopPropagation();
          const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
          setDragOver({
            type: 'trigger',
            id,
            before: e.clientY < rect.top + rect.height / 2,
          });
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOver(null);
        }}
        onDrop={(e) => {
          const dragged = e.dataTransfer.getData('application/x-trigger-id');
          setDragOver(null);
          if (!dragged || dragged === id) return;
          e.preventDefault();
          e.stopPropagation();
          const folder = Object.keys(folderTriggers).find((fid) => folderTriggers[fid]?.includes(id));
          if (!folder) return;
          const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
          moveTriggerToTrigger(dragged, folder, id, e.clientY < rect.top + rect.height / 2);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          setCtxMenu({ x: e.clientX, y: e.clientY, triggerId: id });
        }}
      >
        <div className="tws-trigger-main">
          <span className="tws-trigger-id">{id}</span>
          {isDraft ? <span className="tws-badge">编辑中</span> : null}
        </div>
        <div className="tws-trigger-actions">
          <label className="tws-priority">
            优先级
            <input
              className="tws-input tws-num"
              type="number"
              step={1}
              value={Number.isInteger(priority) ? priority : 0}
              onChange={(e) => setPriority(id, Math.round(Number(e.target.value) || 0))}
            />
          </label>
          <button type="button" className="tws-mini" onClick={() => startEditTrigger(id)}>
            编辑
          </button>
          {isDraft ? null : (
            <button
              type="button"
              className="tws-mini"
              onClick={() => {
                const next = window.prompt('新的触发器 id（≤64 字符）', id);
                if (next !== null) renameTrigger(id, next);
              }}
            >
              改名
            </button>
          )}
          <button
            type="button"
            className="tws-mini tws-danger"
            onClick={() => {
              if (window.confirm(`删除触发器「${id}」？`)) deleteTrigger(id);
            }}
          >
            删除
          </button>
        </div>
      </div>
    );
  };

  const renderFolder = (folder: FolderModel): JSX.Element => {
    const children = folders.filter((f) => f.parentId === folder.id);
    const ids = [...(folderTriggers[folder.id] || [])];
    if (draftId && editing?.folderId === folder.id && !ids.includes(draftId)) ids.push(draftId);
    return (
      <div key={folder.id} className="tws-folder-block">
        <div
          className={`tws-folder${
            dragOver?.type === 'folder' && dragOver.id === folder.id ? ' drop-target' : ''
          }`}
          data-folder-id={folder.id}
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver({ type: 'folder', id: folder.id });
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOver(null);
          }}
          onDrop={(e) => {
            const dragged = e.dataTransfer.getData('application/x-trigger-id');
            setDragOver(null);
            if (!dragged) return;
            e.preventDefault();
            e.stopPropagation();
            moveTriggerToFolder(dragged, folder.id);
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            if (window.confirm(`删除文件夹「${folder.name}」？其内容会移动到上一级。`)) deleteFolder(folder.id);
          }}
        >
          <button type="button" className="tws-folder-toggle" onClick={() => toggleFolder(folder.id)}>
            {folder.collapsed ? '▸' : '▾'}
          </button>
          {renamingFolderId === folder.id ? (
            <input
              className="tws-input tws-folder-rename"
              value={folderNameDraft}
              autoFocus
              maxLength={64}
              onChange={(e) => setFolderNameDraft(e.target.value)}
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitFolderRename(folder.id);
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  renamingRef.current = null;
                  setRenamingFolderId(null);
                  setFolderNameDraft('');
                }
              }}
              onBlur={() => commitFolderRename(folder.id)}
            />
          ) : (
            <span
              className="tws-folder-name"
              title="点击改名"
              onClick={() => {
                renamingRef.current = folder.id;
                setRenamingFolderId(folder.id);
                setFolderNameDraft(folder.name);
              }}
            >
              {folder.name}
            </span>
          )}
          <span className="tws-folder-actions">
            <button type="button" className="tws-mini" title="新建触发器" onClick={() => create(folder.id)}>
              ＋
            </button>
            <button type="button" className="tws-mini" title="新建子文件夹" onClick={() => addFolder(folder.id)}>
              ＋夹
            </button>
          </span>
        </div>
        {folder.collapsed ? null : (
          <div
            className="tws-folder-children"
            data-folder-id={folder.id}
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver({ type: 'folder', id: folder.id });
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOver(null);
            }}
            onDrop={(e) => {
              const dragged = e.dataTransfer.getData('application/x-trigger-id');
              setDragOver(null);
              if (!dragged) return;
              e.preventDefault();
              e.stopPropagation();
              moveTriggerToFolder(dragged, folder.id);
            }}
          >
            {children.map(renderFolder)}
            {ids.map(renderTrigger)}
          </div>
        )}
      </div>
    );
  };

  const roots = folders.filter((f) => !f.parentId);

  return (
    <div className="tws-manager">
      <div className="tws-new">
        <input
          id="trg-new-id"
          className="tws-input"
          value={newId}
          maxLength={64}
          placeholder="触发器 id（≤64 字符）"
          onChange={(e) => setNewId(e.target.value)}
        />
        <button type="button" id="btn-trg-create" className="tws-primary" onClick={() => create(null)}>
          ＋ 新建触发器
        </button>
        <button type="button" id="btn-trg-folder" className="tws-mini" onClick={() => addFolder(roots[0]?.id ?? null)}>
          ＋ 新建文件夹
        </button>
      </div>
      <div id="trigger-list" className="tws-trigger-list">
        {roots.map(renderFolder)}
      </div>
      <TriggerDebugPanel />
      <p className="tws-hint">点击「编辑」回到左侧脚本区；拖动触发器可跨文件夹排序。</p>
    </div>
  );
}
