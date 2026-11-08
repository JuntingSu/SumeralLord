// 新触发器工作区的宿主：初始化、吸附区域、全局行点击、右键菜单、对话框。
import { useEffect } from 'react';
import { useEditorStore } from '../../store/editorStore';
import { pickZoneOf } from '../pick-rules';
import { useTriggerWorkspace } from '../workspace-store';
import { TriggerDialogs } from './TriggerDialogs';
import '../trigger.css';

export function TriggerWorkspaceHost() {
  const map = useEditorStore((s) => s.map);
  const editorId = useEditorStore((s) => s.editorId);
  const initForMap = useTriggerWorkspace((s) => s.initForMap);
  const pick = useTriggerWorkspace((s) => s.pick);
  const ctxMenu = useTriggerWorkspace((s) => s.ctxMenu);
  const setCtxMenu = useTriggerWorkspace((s) => s.setCtxMenu);
  const deleteTrigger = useTriggerWorkspace((s) => s.deleteTrigger);
  const removeNode = useTriggerWorkspace((s) => s.removeNode);
  const moveTriggerToFolder = useTriggerWorkspace((s) => s.moveTriggerToFolder);
  const folders = useTriggerWorkspace((s) => s.folders);

  useEffect(() => {
    if (map) initForMap();
  }, [map, editorId, initForMap]);

  useEffect(() => {
    document.body.classList.toggle('tws-picking', !!pick);
    return () => document.body.classList.remove('tws-picking');
  }, [pick]);

  useEffect(() => {
    const ids = ['canvas-wrap', 'right', 'player-list', 'trigger-list'];
    for (const id of ids) document.getElementById(id)?.classList.remove('pick-zone');
    if (!pick) return;
    const zone = pickZoneOf(pick.kind);
    if (zone === 'board') document.getElementById('canvas-wrap')?.classList.add('pick-zone');
    if (zone === 'players') {
      document.getElementById('right')?.classList.add('pick-zone');
      document.getElementById('player-list')?.classList.add('pick-zone');
      useEditorStore.getState().setActiveTab('players');
    }
    if (zone === 'triggers') {
      document.getElementById('right')?.classList.add('pick-zone');
      document.getElementById('trigger-list')?.classList.add('pick-zone');
      useEditorStore.getState().setActiveTab('triggers');
    }
  }, [pick]);

  useEffect(() => {
    const onClick = (e: MouseEvent): void => {
      const current = useTriggerWorkspace.getState().pick;
      if (!current) return;
      const target = e.target as Element | null;
      if (!target) return;
      if (current.kind.startsWith('board.')) {
        if (!target.closest('#canvas-wrap')) useTriggerWorkspace.getState().cancelPick();
        return;
      }
      if (current.kind === 'list.force') {
        const row = target.closest('.prow[data-seat]') as HTMLElement | null;
        if (row) {
          e.preventDefault();
          e.stopPropagation();
          useTriggerWorkspace.getState().handlePlayerPick(Number(row.dataset.seat));
        } else {
          useTriggerWorkspace.getState().cancelPick();
        }
        return;
      }
      if (current.kind === 'list.trigger' || current.kind === 'list.text' || current.kind === 'list.var') {
        const row = target.closest('[data-trigger-id]') as HTMLElement | null;
        if (row) {
          e.preventDefault();
          e.stopPropagation();
          useTriggerWorkspace.getState().handleTriggerPick(String(row.dataset.triggerId));
        } else if (!target.closest('[data-pick-kind]')) {
          useTriggerWorkspace.getState().cancelPick();
        }
      }
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, []);

  useEffect(() => {
    if (!ctxMenu) return;
    const close = (): void => setCtxMenu(null);
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close();
    };
    const onDown = (e: MouseEvent): void => {
      const el = e.target as Element | null;
      if (el?.closest('.tws-ctx')) return;
      close();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onDown);
    window.addEventListener('scroll', close, true);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('scroll', close, true);
    };
  }, [ctxMenu, setCtxMenu]);

  return (
    <>
      <TriggerDialogs />
      {ctxMenu ? (
        <div className="tws-ctx" style={{ left: ctxMenu.x, top: ctxMenu.y }}>
          {ctxMenu.nodeUid !== undefined ? (
            <>
              <button type="button" onClick={() => { removeNode(ctxMenu.nodeUid as number); setCtxMenu(null); }}>删除组件</button>
            </>
          ) : null}
          {ctxMenu.triggerId ? (
            <>
              <button type="button" onClick={() => { deleteTrigger(ctxMenu.triggerId as string); setCtxMenu(null); }}>删除触发器</button>
              {folders.length > 1 ? <div className="tws-ctx-head">转移到文件夹</div> : null}
              {folders.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => {
                    moveTriggerToFolder(ctxMenu.triggerId as string, f.id);
                    setCtxMenu(null);
                  }}
                >
                  {f.name}
                </button>
              ))}
            </>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
