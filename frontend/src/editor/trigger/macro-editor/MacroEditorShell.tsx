// 三区宏编辑器外壳：左基础信息、中组件库+宏体+符号坞、右展示/预览/校验。
import { useCallback, useEffect, useState } from 'react';
import { EditorProvider } from '../editor/ui/context';
import { DragProvider } from '../editor/ui/DragLayer';
import { PickerModals } from '../editor/ui/PickerModals';
import '../editor/pickers/builtin-inputs';
import '../editor/ui/editor.css';
import './macro-editor.css';
import type { EditorIssue } from '../editor/model/types';
import { BodyCanvas } from './BodyCanvas';
import { DisplayEditor } from './DisplayEditor';
import { Icon, IconSprite } from './Icon';
import { InfoPanel } from './InfoPanel';
import { OpPalette } from './OpPalette';
import { Preview } from './Preview';
import { SymbolDock } from './SymbolDock';
import { TopBar } from './TopBar';
import { ValidationPanel } from './ValidationPanel';
import type { SymbolSelect } from './SentenceCard';
import type { MacroCatalogEntry } from '../editor/model/macro-catalog';
import type { MacroEditorApi } from './use-macro-editor';

export interface ToastState {
  message: string;
  kind?: 'ok' | 'error' | 'warn';
}

export function MacroEditorShell({
  api,
  assetId,
  assetName,
  setAssetName,
  description,
  setDescription,
  tags,
  setTags,
  cover,
  onPickCover,
  onRemoveCover,
  dirty,
  busy,
  catalog,
  onBack,
  onSave,
  onPublish,
  onSwitch,
  onNew,
  toast,
}: {
  api: MacroEditorApi;
  assetId: string | null;
  assetName: string;
  setAssetName: (name: string) => void;
  description: string;
  setDescription: (text: string) => void;
  tags: string[];
  setTags: (tags: string[]) => void;
  cover: string | null;
  onPickCover: () => void;
  onRemoveCover: () => void;
  dirty: boolean;
  busy: boolean;
  catalog: MacroCatalogEntry[];
  onBack: () => void;
  onSave: () => void;
  onPublish: () => void;
  onSwitch: (assetId: string) => void;
  onNew: () => void;
  toast: ToastState | null;
}) {
  const [paletteCollapsed, setPaletteCollapsed] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [view, setView] = useState<'canvas' | 'display'>('canvas');
  const [dockCollapsed, setDockCollapsed] = useState(false);
  const [selected, setSelected] = useState<SymbolSelect | null>(() => {
    if (api.meta.family === 'value' && api.state.doc.values[0]) {
      return { kind: 'value', id: api.state.doc.values[0].uid };
    }
    return null;
  });

  useEffect(() => {
    const uid = api.state.doc.selection.valueUid;
    if (uid) setSelected({ kind: 'value', id: uid });
  }, [api.state.doc.selection.valueUid]);

  useEffect(() => {
    const onResize = (): void => {
      if (window.innerWidth > 1180) setInfoOpen(false);
      if (window.innerWidth > 760) setPaletteOpen(false);
    };
    onResize();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return;
      }
      const mod = event.ctrlKey || event.metaKey;
      if (!mod) return;
      if (event.key.toLowerCase() === 'z' && !event.shiftKey) {
        event.preventDefault();
        api.dispatch({ type: 'undo' });
      } else if (event.key.toLowerCase() === 'y' || (event.key.toLowerCase() === 'z' && event.shiftKey)) {
        event.preventDefault();
        api.dispatch({ type: 'redo' });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [api]);

  const locateNode = useCallback((uid: string) => {
    setView('canvas');
    requestAnimationFrame(() => {
      const element = document.querySelector(`[data-node-uid="${uid}"]`);
      if (!(element instanceof HTMLElement)) return;
      element.scrollIntoView({ block: 'center', behavior: 'smooth' });
      element.classList.add('flash');
      window.setTimeout(() => element.classList.remove('flash'), 1100);
    });
  }, []);

  const jumpIssue = (issue: EditorIssue): void => {
    if (issue.code.startsWith('display.')) {
      setView('display');
      document.querySelector('.display-sec')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      return;
    }
    if (issue.code === 'hole.orphan') {
      const match = /参数 (\S+)/.exec(issue.message);
      if (match) {
        setSelected({ kind: 'hole', id: match[1] });
        return;
      }
    }
    if (issue.code === 'value.orphan') {
      const label = /值组件 (\S+) /.exec(issue.message)?.[1];
      const info = api.values.find((entry) => entry.label === label);
      if (info) {
        setSelected({ kind: 'value', id: info.node.uid });
        return;
      }
    }
    if (issue.nodeUid) {
      locateNode(issue.nodeUid);
      return;
    }
    document.querySelector('.validation-sec')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };

  const newHole = (): string => {
    const name = api.newHole();
    setSelected({ kind: 'hole', id: name });
    return name;
  };

  const newSlot = (): string => {
    const name = api.newSlot(api.meta.family === 'effect' ? 'effect' : 'condition');
    setSelected({ kind: 'slot', id: name });
    return name;
  };

  const closeOverlays = (): void => {
    setInfoOpen(false);
    setPaletteOpen(false);
  };

  return (
    <EditorProvider
      value={{
        state: api.state,
        dispatch: api.dispatch,
        profile: api.profile,
        issues: api.issues,
        mapView: null,
        readOnly: false,
        slotRefs: api.slotRefs,
        slotLabels: Object.fromEntries(api.slots.map((info) => [info.slot.name, info.annotation])),
        holeOptions: api.holeOptions,
        holeTypes: Object.fromEntries(api.holes.map((hole) => [hole.name, hole.types])),
        renameHole: api.renameHole,
        createHole: api.newHole,
      }}
    >
      <DragProvider>
        <div
          className={`mxe-app${infoOpen ? ' info-open' : ''}${paletteOpen ? ' palette-open' : ''}`}
          data-view={view}
        >
          <IconSprite />
          <TopBar
            api={api}
            dirty={dirty}
            busy={busy}
            issues={api.issues}
            catalog={catalog}
            assetId={assetId}
            canUndo={api.state.past.length > 0}
            onUndo={() => api.dispatch({ type: 'undo' })}
            onBack={onBack}
            onToggleInfo={() => setInfoOpen((open) => !open)}
            onSave={onSave}
            onPublish={onPublish}
            onSwitch={onSwitch}
            onNew={onNew}
          />
          <div className="work">
            <InfoPanel
              meta={api.meta}
              setMeta={api.setMeta}
              assetName={assetName}
              setAssetName={setAssetName}
              description={description}
              setDescription={setDescription}
              tags={tags}
              setTags={setTags}
              cover={cover}
              onPickCover={onPickCover}
              onRemoveCover={onRemoveCover}
              onClose={() => setInfoOpen(false)}
            />
            <main className={`center${paletteCollapsed ? ' palette-collapsed' : ''}`} data-component="MacroEditor">
              <div className="center-main">
                <OpPalette
                  api={api}
                  onToggle={() => setPaletteCollapsed((value) => !value)}
                  onAdded={(family, uid) => {
                    if (family === 'value') setSelected({ kind: 'value', id: uid });
                    if (family === 'condition' || family === 'effect') locateNode(uid);
                    if (paletteOpen) setPaletteOpen(false);
                  }}
                />
                <BodyCanvas
                  api={api}
                  holes={api.holes}
                  slots={api.slots}
                  onOpenPalette={() => {
                    setPaletteCollapsed(false);
                    setPaletteOpen(true);
                  }}
                  onNewHole={newHole}
                  onNewSlot={newSlot}
                  onSelectSymbol={setSelected}
                />
              </div>
              <SymbolDock
                api={api}
                selected={selected}
                onSelect={setSelected}
                onNewHole={newHole}
                onNewSlot={newSlot}
                collapsed={dockCollapsed}
                onToggle={() => setDockCollapsed((value) => !value)}
                onLocateNode={locateNode}
              />
            </main>
            <aside className="right" aria-label="展示文本、预览与校验">
              <DisplayEditor api={api} onSelectSymbol={setSelected} />
              <Preview api={api} onSelectSymbol={setSelected} />
              <ValidationPanel issues={api.issues} onJump={jumpIssue} />
            </aside>
          </div>
          <nav className="mobile-tabs" aria-label="区域切换">
            <button
              type="button"
              className={view === 'canvas' && !infoOpen ? 'on' : ''}
              onClick={() => {
                setView('canvas');
                setInfoOpen(false);
                setPaletteOpen(false);
              }}
            >
              <Icon name="layers" size={16} />
              宏体
            </button>
            <button
              type="button"
              className={paletteOpen ? 'on' : ''}
              onClick={() => {
                setPaletteOpen((open) => !open);
                setInfoOpen(false);
              }}
            >
              <Icon name="grid" size={16} />
              组件
            </button>
            <button
              type="button"
              className={view === 'display' ? 'on' : ''}
              onClick={() => {
                setView('display');
                setInfoOpen(false);
                setPaletteOpen(false);
              }}
            >
              <Icon name="edit" size={16} />
              展示
            </button>
            <button
              type="button"
              className={infoOpen ? 'on' : ''}
              onClick={() => {
                setView('canvas');
                setInfoOpen(true);
                setPaletteOpen(false);
              }}
            >
              <Icon name="info" size={16} />
              信息
            </button>
          </nav>
          <div
            className={`scrim${infoOpen || paletteOpen ? ' on' : ''}`}
            onClick={closeOverlays}
            aria-hidden="true"
          />
          <div className={`toast${toast ? ' on' : ''}${toast?.kind === 'error' ? ' error' : toast?.kind === 'warn' ? ' warn' : ''}`} role="status" aria-live="polite">
            {toast && <Icon name={toast.kind === 'error' ? 'warn' : 'info'} size={13} />}
            {toast?.message}
          </div>
        </div>
        <PickerModals />
      </DragProvider>
    </EditorProvider>
  );
}

