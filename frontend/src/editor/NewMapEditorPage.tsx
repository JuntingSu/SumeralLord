// /mapeditor：地图工作室。画布优先，左画笔 / 右检查器；触发器在「剧本模式」三栏内编辑。
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import type { AssetMeta, MapFileData } from '@dl/shared';
import { useAuth } from '../stores/auth';
import { IconSprite } from './trigger/macro-editor/Icon';
import { StudioTopBar } from './studio/TopBar';
import { BrushPanel } from './studio/BrushPanel';
import { CanvasStage } from './studio/CanvasStage';
import { Inspector, type ConfirmRequest } from './studio/Inspector';
import { TriggerListPanel } from './studio/TriggerListPanel';
import { ScriptEditorPanel } from './studio/ScriptEditorPanel';
import { MobileBrushBar } from './studio/MobileBrushBar';
import { NewMapDialog } from './studio/NewMapDialog';
import { OpenDialog } from './studio/OpenDialog';
import { TerrainLibraryDialog } from './studio/TerrainLibraryDialog';
import { SizeDialog } from './studio/SizeDialog';
import { ConfirmDialog, LeaveDialog, MobileSheet, Resizer } from './studio/ui';
import { consumeEditorSnapshot, stashEditorSnapshot, writePveHandoff } from './core/handoff';
import {
  decodeMapCodeToMap,
  downloadMap,
  loadMap,
  loadUserMap,
  loadUserMapMeta,
  parseMapJson,
  searchMaps,
} from './core/io';
import { createDefaultMap, defaultAuthor, randomId } from './core/map';
import { blockingIssues, collectMapIssues, type MapIssue } from './core/validate';
import { useEditorStore, type InspectorTab } from './store/editorStore';
import { useMapTriggerSession } from './trigger/editor/state/map-session';
import { batchAssetMeta } from '../api/assets';
import './trigger/macro-editor/macro-editor.css';
import './studio/map-studio.css';

const MOBILE_QUERY = '(max-width: 960px), ((pointer: coarse) and (max-width: 1024px))';

function useMobile(): boolean {
  const [mobile, setMobile] = useState(() => window.matchMedia(MOBILE_QUERY).matches);
  useEffect(() => {
    const mql = window.matchMedia(MOBILE_QUERY);
    const onChange = (): void => setMobile(mql.matches);
    mql.addEventListener('change', onChange);
    window.addEventListener('resize', onChange);
    return () => {
      mql.removeEventListener('change', onChange);
      window.removeEventListener('resize', onChange);
    };
  }, []);
  return mobile;
}

function useWindowWidth(): number {
  const [width, setWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    const onResize = (): void => setWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return width;
}

function useMapIssues(map: MapFileData | null, mapVersion: number): MapIssue[] {
  const [issues, setIssues] = useState<MapIssue[]>([]);
  useEffect(() => {
    if (!map) {
      setIssues([]);
      return;
    }
    const timer = window.setTimeout(() => setIssues(collectMapIssues(map)), 260);
    return () => window.clearTimeout(timer);
  }, [map, mapVersion]);
  return issues;
}

function toInspectorTab(value: string): InspectorTab {
  if (value === 'players' || value === 'terrains' || value === 'check') return value;
  if (value === 'triggers') return 'check';
  return 'map';
}

export default function NewMapEditorPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const user = useAuth((state) => state.user);
  const mobile = useMobile();
  const viewportWidth = useWindowWidth();

  const mapVersion = useEditorStore((state) => state.mapVersion);
  const map = useEditorStore((state) => state.map);
  const editorId = useEditorStore((state) => state.editorId);
  const status = useEditorStore((state) => state.status);
  const work = useEditorStore((state) => state.work);
  const brush = useEditorStore((state) => state.brush);
  const terrainMeta = useEditorStore((state) => state.terrainMeta);
  const activeTab = useEditorStore((state) => state.activeTab);
  const undoDepth = useEditorStore((state) => state.undoStack.length);
  const redoDepth = useEditorStore((state) => state.redoStack.length);
  const setMap = useEditorStore((state) => state.setMap);
  const setStatus = useEditorStore((state) => state.setStatus);
  const setActiveTab = useEditorStore((state) => state.setActiveTab);
  const setView = useEditorStore((state) => state.setView);
  const setBrush = useEditorStore((state) => state.setBrush);
  const setTerrainMeta = useEditorStore((state) => state.setTerrainMeta);
  const unlinkWork = useEditorStore((state) => state.unlinkWork);
  const attachWork = useEditorStore((state) => state.attachWork);
  const syncWork = useEditorStore((state) => state.syncWork);
  const saveAsWork = useEditorStore((state) => state.saveAsWork);
  const undo = useEditorStore((state) => state.undo);
  const redo = useEditorStore((state) => state.redo);
  const resize = useEditorStore((state) => state.resize);
  const addTerrain = useEditorStore((state) => state.addTerrain);
  const isWorkDirty = useEditorStore((state) => state.isWorkDirty);
  const syncingWork = useEditorStore((state) => state.syncingWork);
  void mapVersion;

  const [mode, setMode] = useState<'edit' | 'script'>('edit');
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const [leftEditWidth, setLeftEditWidth] = useState(282);
  const [leftScriptWidth, setLeftScriptWidth] = useState(300);
  const [rightEditWidth, setRightEditWidth] = useState(384);
  const [rightScriptWidth, setRightScriptWidth] = useState(520);
  const [dialog, setDialog] = useState<'new' | 'open' | 'terrains' | null>(null);
  const [confirmState, setConfirmState] = useState<ConfirmRequest | null>(null);
  const [leave, setLeave] = useState<{ action: () => void } | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [savingLocal, setSavingLocal] = useState(false);
  const [mobileSettings, setMobileSettings] = useState(false);
  const [sizeOpen, setSizeOpen] = useState(false);

  const issues = useMapIssues(map, mapVersion);
  const errors = issues.filter((issue) => issue.level === 'error').length;
  const warnings = issues.length - errors;
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setDirty(isWorkDirty()), 220);
    return () => window.clearTimeout(timer);
  }, [isWorkDirty, mapVersion, work]);
  const triggerCount = map?.triggers?.length ?? 0;

  // ---------- 地形栏元数据 ----------
  useEffect(() => {
    const refs = map?.terrain_refs;
    if (!refs || refs.length === 0) {
      setTerrainMeta({});
      return;
    }
    let alive = true;
    batchAssetMeta(refs.map((ref) => ({ id: ref.asset_id, version: ref.version })))
      .then((result) => {
        if (!alive) return;
        const next: Record<number, AssetMeta> = {};
        refs.forEach((ref, index) => {
          const item = result.items[index];
          if (item) next[ref.slot] = item;
        });
        setTerrainMeta(next);
      })
      .catch(() => {
        if (alive) setTerrainMeta({});
      });
    return () => {
      alive = false;
    };
  }, [map?.terrain_refs, setTerrainMeta]);

  // ---------- 启动 ----------
  const bootedRef = useRef(false);
  const pendingLeave = useRef<(() => void) | null>(null);
  const allowUnload = useRef(false);

  useEffect(() => {
    if (bootedRef.current) return;
    bootedRef.current = true;
    useEditorStore.getState().setTool('pan');
    void (async () => {
      const snapshot = consumeEditorSnapshot();
      if (snapshot) {
        setMap(snapshot.map, snapshot.workId ?? randomId());
        setActiveTab(toInspectorTab(snapshot.activeTab));
        if (snapshot.workId) {
          try {
            const meta = await loadUserMapMeta(snapshot.workId);
            attachWork(meta, null);
            useEditorStore.setState((state) => ({
              work: state.work ? { ...state.work, hash: snapshot.workHash } : state.work,
            }));
          } catch {
            /* 作品元数据不可用时仍保留地图快照 */
          }
        }
        setView(snapshot.view);
        setStatus('已返回地图编辑器');
        return;
      }

      const workId = searchParams.get('work');
      if (workId) {
        try {
          const [meta, serverMap] = await Promise.all([loadUserMapMeta(workId), loadUserMap(workId)]);
          let mapData: MapFileData = serverMap;
          let fromPve = false;
          const raw = sessionStorage.getItem('dl_editor_map_v1');
          if (raw) {
            sessionStorage.removeItem('dl_editor_map_v1');
            try {
              const parsed = JSON.parse(raw) as { map?: MapFileData } | MapFileData;
              const returned = parsed && typeof parsed === 'object' && 'map' in parsed ? parsed.map : parsed;
              if (returned && typeof returned === 'object') {
                mapData = returned as MapFileData;
                fromPve = true;
              }
            } catch {
              /* 回传解析失败时使用服务器版本 */
            }
          }
          setMap(mapData, meta.id);
          attachWork(meta, serverMap);
          setStatus(
            fromPve
              ? `已返回个人作品「${mapData.title || meta.title}」`
              : `已打开我的作品「${mapData.title || meta.title}」`,
          );
          return;
        } catch (err) {
          setStatus(`打开个人作品失败：${err instanceof Error ? err.message : String(err)}`, 'error');
        }
      }

      const raw = sessionStorage.getItem('dl_editor_map_v1');
      if (raw) {
        sessionStorage.removeItem('dl_editor_map_v1');
        try {
          const parsed = JSON.parse(raw) as { id?: string; map?: MapFileData } | MapFileData;
          const returned = parsed && typeof parsed === 'object' && 'map' in parsed ? parsed.map : (parsed as MapFileData);
          if (!returned || typeof returned !== 'object') throw new Error('地图数据为空');
          const id = (parsed as { id?: string }).id || (returned as MapFileData).id || randomId();
          const errors = blockingIssues(returned);
          setMap(returned, id);
          setStatus(
            errors.length
              ? `已从 PVE 导入「${returned.title || id}」（${errors.length} 处校验问题，请检查）`
              : `已从 PVE 返回并导入「${returned.title || id}」`,
            errors.length ? 'error' : 'ok',
          );
          return;
        } catch {
          setStatus('PVE 地图回传解析失败，已改为加载服务器地图', 'error');
        }
      }

      try {
        const list = await searchMaps('');
        const preferred = list.find((item) => item.id === 'map_duo_plain') || list[0];
        if (preferred) {
          const serverMap = await loadMap(preferred.id);
          setMap(serverMap, serverMap.id);
          setStatus(`已加载服务器地图 ${serverMap.title}`);
          return;
        }
        throw new Error('服务器地图库为空');
      } catch {
        const fallback = createDefaultMap(7, 10, 2);
        fallback.author = defaultAuthor(user?.username);
        setMap(fallback, randomId());
        setStatus('已创建默认地图（未连接服务器）');
      }
    })();
  }, [attachWork, searchParams, setActiveTab, setMap, setStatus, setView, user?.username]);

  // ---------- 状态复位 ----------
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const current = useEditorStore.getState().status;
      if (current.id === status.id && current.text !== '就绪') {
        useEditorStore.setState({ status: { text: '就绪', kind: 'ok', id: current.id + 1 } });
      }
    }, 4200);
    return () => window.clearTimeout(timer);
  }, [status.id, status.text]);

  // ---------- 自动同步 ----------
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (useEditorStore.getState().work) void syncWork(false);
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [syncWork]);

  // ---------- 键盘 / 拖放 / 离开保护 ----------
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const tag = (document.activeElement?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') {
        event.preventDefault();
        redo();
      } else if (event.key === 'Escape') {
        if (modeRef.current === 'script') useMapTriggerSession.getState().cancelPick();
        const state = useEditorStore.getState();
        if (modeRef.current !== 'script' && state.tool !== 'pan') state.setTool('pan');
      }
    };
    const onDragOver = (event: DragEvent): void => event.preventDefault();
    const onDrop = (event: DragEvent): void => {
      event.preventDefault();
      const file = event.dataTransfer?.files?.[0];
      if (file && /\.json$/i.test(file.name)) void openFile(file);
    };
    const onBeforeUnload = (event: BeforeUnloadEvent): void => {
      if (allowUnload.current || !isWorkDirty()) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('drop', onDrop);
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('drop', onDrop);
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, [isWorkDirty, redo, undo]);

  // ---------- 浏览器后退 ----------
  useEffect(() => {
    const onPop = (): void => {
      if (allowUnload.current || !isWorkDirty()) return;
      window.history.pushState(null, '', window.location.href);
      pendingLeave.current = () => {
        allowUnload.current = true;
        window.history.back();
      };
      setLeave({ action: pendingLeave.current });
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [isWorkDirty]);

  // ---------- 作品 URL / 标题 ----------
  useEffect(() => {
    if (!work) return;
    const url = new URL(window.location.href);
    url.searchParams.set('work', work.id);
    window.history.replaceState(null, '', url.toString());
  }, [work]);

  useEffect(() => {
    document.title = `${map?.title || editorId} · 数字领主地图工作室`;
  }, [editorId, map?.title]);

  // 离开工作室（SPA 内跳转不会重载 index.html）时恢复站点默认标题
  useEffect(() => () => {
    document.title = '数字领主';
  }, []);

  const requestLeave = useCallback(
    (action: () => void) => {
      if (!isWorkDirty()) {
        action();
        return;
      }
      pendingLeave.current = action;
      setLeave({ action });
    },
    [isWorkDirty],
  );

  const discardAndLeave = (): void => {
    const action = pendingLeave.current;
    pendingLeave.current = null;
    setLeave(null);
    allowUnload.current = true;
    action?.();
  };

  const saveAndLeave = async (): Promise<void> => {
    setLeaving(true);
    try {
      const ok = useEditorStore.getState().work
        ? await syncWork(true)
        : await saveAsWork(user?.username);
      if (!ok) {
        // 保存失败时退出弹窗，让顶栏/错误 toast 可见；用户可修复后再离开
        setLeave(null);
        return;
      }
      discardAndLeave();
    } finally {
      setLeaving(false);
    }
  };

  const saveWork = async (): Promise<void> => {
    if (savingLocal) return;
    setSavingLocal(true);
    try {
      await saveAsWork(user?.username);
    } finally {
      setSavingLocal(false);
    }
  };

  const openPve = (test: boolean): void => {
    const state = useEditorStore.getState();
    if (!state.map) {
      setStatus('没有地图可游玩', 'error');
      return;
    }
    const errors = blockingIssues(state.map);
    if (errors.length) {
      setStatus(`校验未通过（${errors.length} 处错误），请先修复`, 'error');
      setActiveTab('check');
      setMode('edit');
      return;
    }
    if (state.map.row > 255 || state.map.column > 255) {
      setStatus(`地图 ${state.map.row}×${state.map.column} 超过 255×255 上限`, 'error');
      return;
    }
    if (state.map.player_num < 2) {
      setStatus('PVE 地图至少需要 2 个势力', 'error');
      return;
    }
    try {
      writePveHandoff(state.map, state.editorId, state.work?.id ?? null, test);
    } catch {
      setStatus('浏览器本地存储不可用，无法带入 PVE', 'error');
      return;
    }
    allowUnload.current = true;
    navigate(test ? '/pve?from=mapeditor&test=1' : '/pve?from=mapeditor');
  };

  const openFile = async (file: File): Promise<boolean> => {
    const result = parseMapJson(await file.text());
    if (!result.ok || !result.map) {
      setStatus(`打开失败：${result.error ?? '未知错误'}`, 'error');
      return false;
    }
    unlinkWork();
    setMap(result.map, randomId());
    setStatus(`已导入 ${file.name}`);
    return true;
  };

  const doExport = (): void => {
    const state = useEditorStore.getState();
    if (!state.map) {
      setStatus('没有地图可导出', 'error');
      return;
    }
    downloadMap(state.map, state.editorId);
    setStatus(`已导出 ${state.editorId}.json`);
  };

  const importCode = async (code: string): Promise<boolean> => {
    const trimmed = code.trim();
    if (!trimmed) {
      setStatus('请先粘贴地图码', 'error');
      return false;
    }
    setStatus('解析地图码中…');
    const result = await decodeMapCodeToMap(trimmed);
    if (!result.ok || !result.map) {
      setStatus(result.error ?? '地图码解析失败', 'error');
      return false;
    }
    const problems = blockingIssues(result.map);
    unlinkWork();
    setMap(result.map, randomId());
    setStatus(
      problems.length
        ? `已从地图码导入「${result.map.title || '未命名'}」（${problems.length} 处校验问题，请检查）`
        : `已从地图码导入「${result.map.title || '未命名'}」`,
      problems.length ? 'error' : 'ok',
    );
    return true;
  };

  const pickWork = async (id: string): Promise<boolean> => {
    try {
      const [meta, serverMap] = await Promise.all([loadUserMapMeta(id), loadUserMap(id)]);
      setMap(serverMap, meta.id);
      attachWork(meta, serverMap);
      setActiveTab('map');
      setStatus(`已打开我的作品「${serverMap.title || meta.title}」`);
      return true;
    } catch (err) {
      setStatus(`打开作品失败：${err instanceof Error ? err.message : String(err)}`, 'error');
      return false;
    }
  };

  const pickServer = async (id: string): Promise<boolean> => {
    try {
      const loaded = await loadMap(id);
      unlinkWork();
      setMap(loaded, loaded.id);
      setActiveTab('map');
      setStatus(`已加载服务器地图 ${loaded.title || id}`);
      return true;
    } catch (err) {
      setStatus(`加载地图失败：${err instanceof Error ? err.message : String(err)}`, 'error');
      return false;
    }
  };

  const viewTerrain = (slot: number, assetId: string, version: number): void => {
    const state = useEditorStore.getState();
    if (!state.map) return;
    stashEditorSnapshot({
      map: JSON.parse(JSON.stringify(state.map)) as MapFileData,
      workId: state.work?.id ?? null,
      workHash: state.work?.hash ?? '',
      activeTab: 'terrains',
      view: { ...state.view },
      dirty: state.isWorkDirty(),
    });
    navigate(`/profile/assets/${encodeURIComponent(assetId)}/view?from=mapeditor&version=${version}&slot=${slot}`);
  };

  const handleResize = (dir: 'top' | 'bottom' | 'left' | 'right', delta: number): void => {
    const state = useEditorStore.getState();
    const run = (): void => resize({ [dir]: delta });
    const triggers = state.map?.triggers?.length ?? 0;
    if (state.map && triggers > 0) {
      setConfirmState({
        title: '调整画布尺寸',
        body: `该地图包含 ${triggers} 个触发器。改变行列会重排地块坐标，可能使触发器里的位置参数失效。`,
        confirmLabel: '继续调整',
        danger: true,
        onConfirm: run,
      });
      return;
    }
    run();
  };

  const importTerrain = (asset: AssetMeta): void => {
    const ok = addTerrain(asset);
    setStatus(ok ? `已导入地形「${asset.name}」` : '该地形已引用或槽位已满', ok ? 'ok' : 'error');
  };

  const openTerrainLibrary = (): void => {
    if (mode === 'script') setMode('edit');
    setMobileSettings(false);
    setDialog('terrains');
  };

  const openSize = (): void => {
    setActiveTab('map');
    setMobileSettings(false);
    setSizeOpen(true);
  };

  const leftWidth = mode === 'edit' ? leftEditWidth : leftScriptWidth;
  const rightWidth = mode === 'edit' ? rightEditWidth : rightScriptWidth;
  const setLeftWidth = mode === 'edit' ? setLeftEditWidth : setLeftScriptWidth;
  const setRightWidth = mode === 'edit' ? setRightEditWidth : setRightScriptWidth;
  // 窄屏收敛侧栏，保证画布仍有可用宽度（移动端另走单栏布局）
  const effectiveLeft = Math.max(220, Math.min(leftWidth, Math.round(viewportWidth * 0.25)));
  const effectiveRight = Math.max(300, Math.min(rightWidth, Math.round(viewportWidth * 0.365)));

  useEffect(() => {
    if (mobile && mode === 'script') setMode('edit');
  }, [mobile, mode]);

  // 剧本模式：画布点击交给触发器拾取；返回绘制时恢复画笔
  useEffect(() => {
    const state = useEditorStore.getState();
    if (mode === 'script' && state.tool !== 'script') state.setTool('script');
    if (mode === 'edit' && state.tool === 'script') state.setTool('pan');
  }, [mode]);
  const importedIds = new Set((map?.terrain_refs ?? []).map((ref) => ref.asset_id));

  const inspector = (
    <Inspector
      map={map}
      mapVersion={mapVersion}
      terrainMeta={terrainMeta}
      issues={issues}
      tab={activeTab}
      onTab={setActiveTab}
      onOpenTerrains={openTerrainLibrary}
      onViewTerrain={viewTerrain}
      confirm={setConfirmState}
      setStatus={setStatus}
    />
  );

  return (
    <div className={`mxe-app nle-app${mobile ? ' is-mobile' : ''}`}>
      <IconSprite />
      <StudioTopBar
        map={map}
        work={work}
        dirty={dirty}
        saving={syncingWork || savingLocal}
        errors={errors}
        warnings={warnings}
        canUndo={undoDepth > 0}
        canRedo={redoDepth > 0}
        mobile={mobile}
        onBack={() => requestLeave(() => {
          allowUnload.current = true;
          navigate('/profile/works');
        })}
        onOpen={() => setDialog('open')}
        onNew={() => setDialog('new')}
        onExport={doExport}
        onSave={() => void saveWork()}
        onTest={() => openPve(true)}
        onUndo={undo}
        onRedo={redo}
        onCheck={() => {
          setMode('edit');
          setActiveTab('check');
          if (mobile) setMobileSettings(true);
        }}
        onSettings={() => setMobileSettings(true)}
        onSize={openSize}
      />

      <main
        className="nle-work"
        style={{ '--nle-left-w': `${effectiveLeft}px`, '--nle-right-w': `${effectiveRight}px` } as CSSProperties}
      >
        <aside className="nle-left" aria-label={mode === 'edit' ? '画笔与生成' : '触发器列表'}>
          {mode === 'edit' ? (
            <BrushPanel
              map={map}
              brush={brush}
              terrainMeta={terrainMeta}
              onBrush={setBrush}
              onOpenTerrains={openTerrainLibrary}
            />
          ) : (
            <TriggerListPanel confirm={setConfirmState} setStatus={setStatus} />
          )}
        </aside>

        <Resizer side="left" width={effectiveLeft} min={220} max={430} onChange={setLeftWidth} />

        <CanvasStage
          map={map}
          mapVersion={mapVersion}
          terrainMeta={terrainMeta}
          mode={mode}
          onMode={setMode}
          onOpenSize={openSize}
          triggerCount={triggerCount}
          mobile={mobile}
        />

        <Resizer side="right" width={effectiveRight} min={300} max={620} onChange={setRightWidth} />

        {mode === 'edit' ? inspector : <ScriptEditorPanel />}
      </main>

      {mobile && mode === 'edit' ? (
        <MobileBrushBar
          map={map}
          brush={brush}
          terrainMeta={terrainMeta}
          onBrush={setBrush}
          onOpenTerrains={openTerrainLibrary}
        />
      ) : null}

      {!dialog && !confirmState && !leave && !mobileSettings && !sizeOpen ? (
        <div
          id="m-toast"
          className={`nle-toast${status.text !== '就绪' ? ' show' : ''}${status.kind === 'error' ? ' is-error' : ''}`}
          role="status"
        >
          {status.text !== '就绪' ? status.text : ''}
        </div>
      ) : null}

      {dialog === 'new' ? (
        <NewMapDialog
          username={user?.username}
          onClose={() => setDialog(null)}
          onCreated={(text) => {
            setActiveTab('map');
            setStatus(text);
          }}
        />
      ) : null}

      {dialog === 'open' ? (
        <OpenDialog
          onClose={() => setDialog(null)}
          onPickWork={pickWork}
          onPickServer={pickServer}
          onOpenFile={openFile}
          onImportCode={importCode}
        />
      ) : null}

      {dialog === 'terrains' ? (
        <TerrainLibraryDialog
          importedIds={importedIds}
          onClose={() => setDialog(null)}
          onPick={importTerrain}
        />
      ) : null}

      {sizeOpen ? (
        <SizeDialog map={map} onResize={handleResize} onClose={() => setSizeOpen(false)} />
      ) : null}

      {confirmState ? (
        <ConfirmDialog
          title={confirmState.title}
          body={confirmState.body}
          confirmLabel={confirmState.confirmLabel}
          danger={confirmState.danger}
          onConfirm={confirmState.onConfirm}
          onClose={() => setConfirmState(null)}
        />
      ) : null}

      {leave ? (
        <LeaveDialog
          syncing={leaving}
          hasWork={!!map}
          lastSyncedAt={work?.lastSyncedAt ?? null}
          onSaveExit={() => void saveAndLeave()}
          onDiscard={discardAndLeave}
          onContinue={() => {
            pendingLeave.current = null;
            setLeave(null);
          }}
        />
      ) : null}

      {mobile && mobileSettings ? (
        <MobileSheet
          title="地图设置"
          subtitle={`${map?.title || '未命名地图'} · ${map?.row ?? 0}×${map?.column ?? 0}`}
          onClose={() => setMobileSettings(false)}
        >
          {inspector}
        </MobileSheet>
      ) : null}
    </div>
  );
}
