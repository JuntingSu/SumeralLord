// /mapeditor：React 版地图编辑器页面（原独立编辑器已下线，路径保持不变）。
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import type { AssetMeta, MapFileData, MapMeta } from '@dl/shared';
import { useAuth } from '../stores/auth';
import { EditorCanvas } from './components/EditorCanvas';
import { LeftPanel } from './components/LeftPanel';
import { RightPanel } from './components/RightPanel';
import { MapTriggerEditorHost } from './trigger/editor/hosts/MapTriggerEditorHost';
import { Topbar } from './components/Topbar';
import { drawPreview } from './canvas/renderer';
import {
  OWNER_COLORS,
  OWNER_LABELS,
  OWNER_ORDER,
  flagColor,
} from './core/constants';
import { terrainLabel, terrainOrder } from './core/terrain-display';
import { consumeEditorSnapshot, writePveHandoff } from './core/handoff';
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
import { blockingIssues } from './core/validate';
import { generate } from './core/generator';
import { createFallbackMap, useEditorStore } from './store/editorStore';
import { batchAssetMeta } from '../api/assets';
import './newmapeditor.css';

const MOBILE_QUERY = '(max-width: 820px), ((pointer: coarse) and (max-width: 1024px))';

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

function structuralConfirm(map: MapFileData | null, action: string): boolean {
  if (!map || !Array.isArray(map.triggers) || map.triggers.length === 0) return true;
  return window.confirm(
    `该地图包含 ${map.triggers.length} 个触发器。${action}会改变地块坐标或势力编号，可能使触发器引用失效。仍要继续吗？`,
  );
}

function MobileBrushBar({ tool }: { tool: string }) {
  const brush = useEditorStore((s) => s.brush);
  const setBrush = useEditorStore((s) => s.setBrush);
  const map = useEditorStore((s) => s.map);
  const mapVersion = useEditorStore((s) => s.mapVersion);
  const terrainMeta = useEditorStore((s) => s.terrainMeta);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [open, setOpen] = useState<'mode' | 'terrain' | 'owner' | 'strength' | null>(null);
  void mapVersion;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = 48 * dpr;
    canvas.height = 42 * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawPreview(ctx, 48, 42, {
      map,
      mode: brush.mode,
      terrain: brush.terrain,
      owner: brush.owner,
      strength: brush.strength,
    });
  }, [brush, map, mapVersion]);

  const ownerItems = [
    ...OWNER_ORDER.map((o) => ({ value: o, label: OWNER_LABELS[o], color: OWNER_COLORS[o] })),
    ...(map?.player_list || []).map((p) => ({ value: p.seat, label: `P${p.seat} ${p.name}`, color: flagColor(p.flag) })),
  ];
  return (
    <div id="mobile-brush" className={`m-only${tool === 'paint' || tool === 'pan' ? ' active' : ''}`}>
      <div className="mb-preview" title="当前画笔效果预览">
        <canvas ref={canvasRef} id="mb-preview-canvas" width={48} height={42} />
      </div>
      <div className="mb-box" onClick={() => setOpen(open === 'mode' ? null : 'mode')}>
        <span className="mb-caption">模式</span>
        <span className="mb-current">{brush.mode === 'all' ? '全部' : brush.mode === 'terrain' ? '仅地形' : '仅兵力'}</span>
        <span className="mb-arrow">▲</span>
        <div className="mb-pop" hidden={open !== 'mode'}>
          {(['all', 'terrain', 'strength'] as const).map((m) => (
            <label key={m} className="chk">
              <input
                type="checkbox"
                checked={brush.mode === m}
                onChange={() => setBrush({ mode: m })}
              />{' '}
              {m === 'all' ? '全部' : m === 'terrain' ? '仅地形' : '仅兵力'}
            </label>
          ))}
        </div>
      </div>
      <div className="mb-box" onClick={() => setOpen(open === 'terrain' ? null : 'terrain')}>
        <span className="mb-caption">地形</span>
        <span className="mb-current">{terrainLabel(brush.terrain, terrainMeta)}</span>
        <span className="mb-arrow">▲</span>
        <div className="mb-pop" hidden={open !== 'terrain'}>
          {terrainOrder(map).map((t) => (
            <label key={t} className="chk">
              <input type="checkbox" checked={brush.terrain === t} onChange={() => setBrush({ terrain: t })} />{' '}
              {terrainLabel(t, terrainMeta)}
            </label>
          ))}
        </div>
      </div>
      <div className="mb-box" onClick={() => setOpen(open === 'owner' ? null : 'owner')}>
        <span className="mb-caption">归属</span>
        <span className="mb-current">
          {brush.owner >= 1 && brush.owner <= 127 ? `P${brush.owner}` : OWNER_LABELS[brush.owner]}
        </span>
        <span className="mb-arrow">▲</span>
        <div className="mb-pop" hidden={open !== 'owner'}>
          {ownerItems.map((it) => (
            <label key={it.value} className="chk">
              <input type="checkbox" checked={brush.owner === it.value} onChange={() => setBrush({ owner: it.value })} />{' '}
              {it.label}
            </label>
          ))}
        </div>
      </div>
      <div className="mb-box" onClick={() => setOpen(open === 'strength' ? null : 'strength')}>
        <span className="mb-caption">兵力</span>
        <span className="mb-current">{brush.strength}</span>
        <span className="mb-arrow">▲</span>
        <div className="mb-pop" hidden={open !== 'strength'}>
          <input
            id="m-strength-input"
            type="number"
            min={0}
            max={255}
            value={brush.strength}
            onChange={(e) => setBrush({ strength: Math.max(0, Math.min(255, Math.round(Number(e.target.value) || 0))) })}
          />
          <button type="button" className="mini" onClick={() => setOpen(null)}>
            确定
          </button>
        </div>
      </div>
    </div>
  );
}

export default function NewMapEditorPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const user = useAuth((s) => s.user);
  const mobile = useMobile();

  useEffect(() => {
    document.body.classList.toggle('mobile', mobile);
    return () => document.body.classList.remove('mobile');
  }, [mobile]);
  const mapVersion = useEditorStore((s) => s.mapVersion);
  const map = useEditorStore((s) => s.map);
  const editorId = useEditorStore((s) => s.editorId);
  const status = useEditorStore((s) => s.status);
  const work = useEditorStore((s) => s.work);
  const tool = useEditorStore((s) => s.tool);
  const setMap = useEditorStore((s) => s.setMap);
  const setStatus = useEditorStore((s) => s.setStatus);
  const setTool = useEditorStore((s) => s.setTool);
  const setActiveTab = useEditorStore((s) => s.setActiveTab);
  const setView = useEditorStore((s) => s.setView);
  const setTerrainMeta = useEditorStore((s) => s.setTerrainMeta);
  const unlinkWork = useEditorStore((s) => s.unlinkWork);
  const attachWork = useEditorStore((s) => s.attachWork);
  const syncWork = useEditorStore((s) => s.syncWork);
  const saveAsWork = useEditorStore((s) => s.saveAsWork);
  const undo = useEditorStore((s) => s.undo);
  const redo = useEditorStore((s) => s.redo);
  const resize = useEditorStore((s) => s.resize);
  const isWorkDirty = useEditorStore((s) => s.isWorkDirty);
  void mapVersion;

  // 地形栏元数据：按当前 terrain_refs 批量拉取名称/作者/缩略图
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

  const bootedRef = useRef(false);
  const pendingLeave = useRef<(() => void) | null>(null);
  const allowUnload = useRef(false);
  const newDlgRef = useRef<HTMLDialogElement>(null);
  const mapcodeDlgRef = useRef<HTMLDialogElement>(null);
  const unsyncedDlgRef = useRef<HTMLDialogElement>(null);
  const settingsDlgRef = useRef<HTMLDialogElement>(null);
  const moreDlgRef = useRef<HTMLDialogElement>(null);
  const serverDlgRef = useRef<HTMLDialogElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [newRow, setNewRow] = useState(7);
  const [newCol, setNewCol] = useState(10);
  const [newPlayers, setNewPlayers] = useState(2);
  const [mapcode, setMapcode] = useState('');
  const [uploadOpen, setUploadOpen] = useState(false);
  const [serverQuery, setServerQuery] = useState('');
  const [serverResults, setServerResults] = useState<MapMeta[] | null>(null);

  // ---------- 启动 ----------
  useEffect(() => {
    if (bootedRef.current) return;
    bootedRef.current = true;
    void (async () => {
      // 从地形只读页返回：恢复未保存地图与编辑器状态
      const snapshot = consumeEditorSnapshot();
      if (snapshot) {
        setMap(snapshot.map, snapshot.workId ?? randomId());
        if (snapshot.workId) {
          try {
            const meta = await loadUserMapMeta(snapshot.workId);
            attachWork(meta, null);
            useEditorStore.setState((s) => ({
              work: s.work ? { ...s.work, hash: snapshot.workHash } : s.work,
            }));
          } catch {
            /* 作品元数据不可用时仍保留地图快照 */
          }
        }
        setActiveTab(snapshot.activeTab);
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
        const preferred = list.find((m) => m.id === 'map_duo_plain') || list[0];
        if (preferred) {
          const serverMap = await loadMap(preferred.id);
          setMap(serverMap, serverMap.id);
          setStatus(`已加载服务器地图 ${serverMap.title}`);
          return;
        }
        throw new Error('服务器地图库为空');
      } catch {
        const fallback = createFallbackMap(defaultAuthor(user?.username));
        setMap(fallback, randomId());
        setStatus('已创建默认地图（未连接服务器）');
      }
    })();
  }, [attachWork, searchParams, setMap, setStatus, user?.username]);

  // ---------- 状态 5 秒复位 ----------
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const current = useEditorStore.getState().status;
      if (current.id === status.id && current.text !== '就绪') {
        useEditorStore.setState({ status: { text: '就绪', kind: 'ok', id: current.id + 1 } });
      }
    }, 5000);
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
    const onKey = (e: KeyboardEvent): void => {
      const tag = (document.activeElement?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redo();
      } else if (e.key === 'Escape') {
        const s = useEditorStore.getState();
        if (s.tool !== 'paint') s.setTool('paint');
      }
    };
    const onDragOver = (e: DragEvent): void => e.preventDefault();
    const onDrop = (e: DragEvent): void => {
      e.preventDefault();
      const file = e.dataTransfer?.files?.[0];
      if (file && /\.json$/i.test(file.name)) void openFile(file);
    };
    const onBeforeUnload = (e: BeforeUnloadEvent): void => {
      if (allowUnload.current || !isWorkDirty()) return;
      e.preventDefault();
      e.returnValue = '';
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

  // ---------- 浏览器后退：SPA 下用 popstate 哨兵拦截未同步更改 ----------
  useEffect(() => {
    const onPop = (): void => {
      if (allowUnload.current || !isWorkDirty()) return;
      window.history.pushState(null, '', window.location.href);
      pendingLeave.current = () => {
        allowUnload.current = true;
        window.history.back();
      };
      unsyncedDlgRef.current?.showModal();
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [isWorkDirty]);

  // ---------- 作品 URL ----------
  useEffect(() => {
    if (!work) return;
    const url = new URL(window.location.href);
    url.searchParams.set('work', work.id);
    window.history.replaceState(null, '', url.toString());
  }, [work]);

  useEffect(() => {
    document.title = `${editorId} · 数字领主地图编辑器`;
  }, [editorId]);

  const requestLeave = useCallback(
    (action: () => void) => {
      if (!isWorkDirty()) {
        action();
        return;
      }
      pendingLeave.current = action;
      unsyncedDlgRef.current?.showModal();
    },
    [isWorkDirty],
  );

  const openPve = (test: boolean): void => {
    const s = useEditorStore.getState();
    if (!s.map) {
      setStatus('没有地图可游玩', 'error');
      return;
    }
    const errors = blockingIssues(s.map);
    if (errors.length) {
      setStatus(`校验未通过（${errors.length} 处错误），请先修复`, 'error');
      return;
    }
    if (s.map.row > 255 || s.map.column > 255) {
      setStatus(`地图 ${s.map.row}×${s.map.column} 超过 255×255 上限`, 'error');
      return;
    }
    if (s.map.player_num < 2) {
      setStatus('PVE 地图至少需要 2 个势力', 'error');
      return;
    }
    try {
      writePveHandoff(s.map, s.editorId, s.work?.id ?? null, test);
    } catch {
      setStatus('浏览器本地存储不可用，无法带入 PVE', 'error');
      return;
    }
    allowUnload.current = true;
    navigate(test ? '/pve?from=mapeditor&test=1' : '/pve?from=mapeditor');
  };

  const openFile = async (file: File): Promise<void> => {
    const res = parseMapJson(await file.text());
    if (!res.ok || !res.map) {
      setStatus(`打开失败：${res.error ?? '未知错误'}`, 'error');
      return;
    }
    unlinkWork();
    setMap(res.map, randomId());
    setStatus(`已导入 ${file.name}`);
  };

  const doExport = (): void => {
    const s = useEditorStore.getState();
    if (!s.map) {
      setStatus('没有地图可导出', 'error');
      return;
    }
    downloadMap(s.map, s.editorId);
    setStatus(`已导出 ${s.editorId}.json`);
  };

  const searchServer = async (): Promise<void> => {
    try {
      const list = await searchMaps(serverQuery);
      setServerResults(list);
    } catch (err) {
      setServerResults([]);
      setStatus(`搜索地图失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  const doNew = (): void => {
    const m = createDefaultMap(
      Math.max(2, Math.min(64, Math.round(newRow || 7))),
      Math.max(2, Math.min(64, Math.round(newCol || 10))),
      Math.max(1, Math.min(8, Math.round(newPlayers || 2))),
    );
    m.author = defaultAuthor(user?.username);
    unlinkWork();
    setMap(m, randomId());
    newDlgRef.current?.close();
    setStatus(`已新建 ${m.row}×${m.column}、${m.player_num} 势力地图`);
  };

  const doMapcode = async (): Promise<void> => {
    const code = mapcode.trim();
    if (!code) {
      setStatus('请先粘贴地图码', 'error');
      return;
    }
    setStatus('解析地图码中…');
    const res = await decodeMapCodeToMap(code);
    if (!res.ok || !res.map) {
      setStatus(res.error ?? '地图码解析失败', 'error');
      return;
    }
    const errors = blockingIssues(res.map);
    unlinkWork();
    setMap(res.map, randomId());
    mapcodeDlgRef.current?.close();
    setMapcode('');
    setStatus(
      errors.length
        ? `已从地图码导入「${res.map.title || '未命名'}」（${errors.length} 处校验问题，请检查）`
        : `已从地图码导入「${res.map.title || '未命名'}」`,
    );
  };

  const resizeBy = (dir: 'top' | 'bottom' | 'left' | 'right', delta: number): void => {
    const s = useEditorStore.getState();
    if (!structuralConfirm(s.map, '调整行列')) return;
    resize({ [dir]: delta });
  };

  // ---------- 右侧面板拖拽 ----------
  useEffect(() => {
    let start: { x: number; w: number } | null = null;
    const onMove = (e: MouseEvent): void => {
      if (!start) return;
      const w = Math.max(240, Math.min(560, start.w + (start.x - e.clientX)));
      useEditorStore.getState().setRightWidth(w);
    };
    const onUp = (): void => {
      start = null;
    };
    const resizer = document.getElementById('right-resizer');
    const onDown = (e: MouseEvent): void => {
      e.preventDefault();
      const right = document.getElementById('right');
      start = { x: e.clientX, w: right?.getBoundingClientRect().width ?? 320 };
    };
    resizer?.addEventListener('mousedown', onDown);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      resizer?.removeEventListener('mousedown', onDown);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  // ---------- 触发器编辑器宽度拖拽 ----------
  useEffect(() => {
    let start: { x: number; w: number } | null = null;
    const onMove = (e: MouseEvent): void => {
      if (!start) return;
      const left = document.getElementById('left');
      if (!left) return;
      const w = Math.max(420, Math.min(680, start.w + (e.clientX - start.x)));
      left.style.width = `${w}px`;
    };
    const onUp = (): void => {
      start = null;
    };
    const resizer = document.getElementById('left-resizer');
    const onDown = (e: MouseEvent): void => {
      const left = document.getElementById('left');
      if (!left || left.classList.contains('collapsed')) return;
      e.preventDefault();
      start = { x: e.clientX, w: left.getBoundingClientRect().width };
    };
    resizer?.addEventListener('mousedown', onDown);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      resizer?.removeEventListener('mousedown', onDown);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [tool, mobile]);

  return (
    <div className={`new-map-editor${mobile ? ' mobile' : ''}`}>
      <Topbar
        onBack={() => requestLeave(() => { allowUnload.current = true; navigate('/modes'); })}
        onNew={() => newDlgRef.current?.showModal()}
        onMapCode={() => mapcodeDlgRef.current?.showModal()}
        onExport={doExport}
        onSaveWork={() => void saveAsWork(user?.username)}
        onPve={(test) => (test ? openPve(true) : requestLeave(() => openPve(false)))}
        onOpenFile={(file) => void openFile(file)}
      />

      <main>
        {!mobile ? <LeftPanel scriptPanel={<MapTriggerEditorHost />} /> : null}
        {!mobile && tool === 'script' ? <div id="left-resizer" title="拖动调整触发器编辑器宽度" /> : null}
        <EditorCanvas>
          <div id="board-actions">
            <button type="button" id="btn-undo" title="撤销 (Ctrl+Z)" onClick={undo}>
              ↩ 撤销
            </button>
            <button type="button" id="btn-redo" title="重做 (Ctrl+Y)" onClick={redo}>
              ↪ 前进
            </button>
          </div>
          {(['top', 'bottom', 'left', 'right'] as const).map((dir) => {
            const label = dir === 'top' ? '上' : dir === 'bottom' ? '下' : dir === 'left' ? '左' : '右';
            return (
              <div className="resize-float" id={`resize-${dir}`} key={dir}>
                <button type="button" data-dir={dir} data-d={1} onClick={() => resizeBy(dir, 1)}>
                  {label}+1
                </button>
                <button type="button" data-dir={dir} data-d={-1} onClick={() => resizeBy(dir, -1)}>
                  {label}-1
                </button>
                <button type="button" data-dir={dir} data-d={5} className="d-only" onClick={() => resizeBy(dir, 5)}>
                  {label}+5
                </button>
                <button type="button" data-dir={dir} data-d={10} className="d-only" onClick={() => resizeBy(dir, 10)}>
                  {label}+10
                </button>
                <button type="button" data-dir={dir} data-d={-2} className="d-only" onClick={() => resizeBy(dir, -2)}>
                  {label}-2
                </button>
                <button type="button" data-dir={dir} data-d={-5} className="d-only" onClick={() => resizeBy(dir, -5)}>
                  {label}-5
                </button>
              </div>
            );
          })}
          {mobile ? (
            <>
              <div id="mobile-toolbar" className="m-only">
                <button type="button" className={tool === 'paint' ? 'active' : ''} title="涂刷" onClick={() => setTool('paint')}>
                  ✏️
                </button>
                <button type="button" className={tool === 'pan' ? 'active' : ''} title="拖动地图" onClick={() => setTool('pan')}>
                  ✋
                </button>
                <button type="button" title="撤销" onClick={undo}>
                  ↩
                </button>
                <button type="button" title="前进" onClick={redo}>
                  ↪
                </button>
              </div>
              <div id="mobile-actions" className="m-only">
                <button type="button" title="地图信息 / 势力" onClick={() => settingsDlgRef.current?.showModal()}>
                  ⚙
                </button>
                <button type="button" title="新建 / 导入 / 随机生成" onClick={() => moreDlgRef.current?.showModal()}>
                  ＋
                </button>
                <button type="button" title="导出 JSON / 导出到服务器 / PVE游玩 / 测试" onClick={() => setUploadOpen((v) => !v)}>
                  📤
                </button>
                <div id="upload-menu" hidden={!uploadOpen}>
                  <button type="button" onClick={() => { setUploadOpen(false); doExport(); }}>📥 导出 JSON</button>
                  <button type="button" onClick={() => { setUploadOpen(false); void saveAsWork(user?.username); }}>💾 保存为我的作品</button>
                  <button type="button" onClick={() => { setUploadOpen(false); requestLeave(() => openPve(false)); }}>🎮 PVE游玩</button>
                  <button type="button" onClick={() => { setUploadOpen(false); openPve(true); }}>🧪 测试</button>
                </div>
              </div>
              <MobileBrushBar tool={tool} />
            </>
          ) : null}
        </EditorCanvas>
        {!mobile ? <div id="right-resizer" title="拖动调整右侧面板宽度" /> : null}
        {!mobile ? <RightPanel /> : null}
      </main>

      <div id="m-toast" className={status.kind === 'error' ? 'error show' : status.text !== '就绪' ? 'ok show' : ''}>
        {status.text}
      </div>

      <dialog id="dlg-new" ref={newDlgRef}>
        <h3>新建地图</h3>
        <div className="frow">
          <label>行数</label>
          <input type="number" min={2} max={64} value={newRow} onChange={(e) => setNewRow(Number(e.target.value))} />
        </div>
        <div className="frow">
          <label>列数</label>
          <input type="number" min={2} max={64} value={newCol} onChange={(e) => setNewCol(Number(e.target.value))} />
        </div>
        <div className="frow">
          <label>势力数</label>
          <input type="number" min={1} max={8} value={newPlayers} onChange={(e) => setNewPlayers(Number(e.target.value))} />
        </div>
        <div className="dlg-btns">
          <button type="button" onClick={() => newDlgRef.current?.close()}>取消</button>
          <button type="button" className="primary" onClick={doNew}>创建</button>
        </div>
      </dialog>

      <dialog id="dlg-mapcode" ref={mapcodeDlgRef}>
        <h3>从地图码导入</h3>
        <p className="hint">
          粘贴旧版地图编辑器导出的地图码（base64 字符串）。将自动转换为本游戏地图：删除星星模式、地形码映射、玩家旗帜重编号（1..30）。
        </p>
        <textarea rows={5} value={mapcode} spellCheck={false} onChange={(e) => setMapcode(e.target.value)} placeholder="粘贴地图码…" />
        <div className="dlg-btns">
          <button type="button" onClick={() => mapcodeDlgRef.current?.close()}>取消</button>
          <button type="button" className="primary" onClick={() => void doMapcode()}>导入</button>
        </div>
      </dialog>

      <dialog id="dlg-unsynced" className="m-dlg" ref={unsyncedDlgRef}>
        <div className="dlg-head">
          <h3>有未同步的更改</h3>
          <button type="button" className="dlg-close" onClick={() => unsyncedDlgRef.current?.close()}>✕</button>
        </div>
        <div className="dlg-body">
          <p className="uw-text">当前地图还有未同步的更改，退出后这些更改将丢失。</p>
          <p className="unsynced-time">
            {work?.lastSyncedAt ? `上次自动同步：${new Date(work.lastSyncedAt).toLocaleString('zh-CN')}` : '尚未自动同步'}
          </p>
          <div className="dlg-btns">
            <button type="button" id="unsynced-cancel" onClick={() => unsyncedDlgRef.current?.close()}>继续编辑</button>
            <button
              type="button"
              id="unsynced-discard"
              className="primary"
              onClick={() => {
                const action = pendingLeave.current;
                pendingLeave.current = null;
                unsyncedDlgRef.current?.close();
                allowUnload.current = true;
                action?.();
              }}
            >
              放弃更改并退出
            </button>
          </div>
        </div>
      </dialog>

      {mobile ? (
        <>
          <dialog id="dlg-settings" className="m-dlg" ref={settingsDlgRef}>
            <div className="dlg-head">
              <h3>地图设置</h3>
              <button type="button" className="dlg-close" onClick={() => settingsDlgRef.current?.close()}>✕</button>
            </div>
            <div className="dlg-body">
              <RightPanel />
            </div>
          </dialog>
          <dialog id="dlg-more" className="m-dlg" ref={moreDlgRef}>
            <div className="dlg-head">
              <h3>新建 / 导入</h3>
              <button type="button" className="dlg-close" onClick={() => moreDlgRef.current?.close()}>✕</button>
            </div>
            <div className="dlg-body dlg-list">
              <button type="button" className="mm-item" onClick={() => { moreDlgRef.current?.close(); newDlgRef.current?.showModal(); }}>🆕 新建</button>
              <button type="button" className="mm-item" onClick={() => fileRef.current?.click()}>📂 本地导入</button>
              <input
                ref={fileRef}
                type="file"
                accept=".json,application/json"
                hidden
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (file) void openFile(file);
                }}
              />
              <button type="button" className="mm-item" onClick={() => { moreDlgRef.current?.close(); mapcodeDlgRef.current?.showModal(); }}>🎴 地图码导入</button>
              <button
                type="button"
                className="mm-item"
                onClick={() => {
                  moreDlgRef.current?.close();
                  serverDlgRef.current?.showModal();
                }}
              >
                🌐 服务器导入
              </button>
              <button
                type="button"
                className="mm-item"
                onClick={() => {
                  moreDlgRef.current?.close();
                  const m = generate({ row: 9, column: 11, playerNum: 2, mode: 'plain' });
                  m.author = defaultAuthor(user?.username);
                  unlinkWork();
                  setMap(m, randomId());
                  setStatus('已生成随机地图（9×11，2 势力）');
                }}
              >
                🎲 随机生成
              </button>
            </div>
          </dialog>
          <dialog id="dlg-serverimport" className="m-dlg" ref={serverDlgRef}>
            <div className="dlg-head">
              <h3>服务器导入</h3>
              <button type="button" className="dlg-close" onClick={() => serverDlgRef.current?.close()}>✕</button>
            </div>
            <div className="dlg-body">
              <div className="si-search">
                <input
                  id="m-server-search"
                  placeholder="搜索服务器地图（标题/作者/简介/标签）"
                  value={serverQuery}
                  onChange={(e) => setServerQuery(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') void searchServer(); }}
                />
                <button type="button" id="m-server-search-btn" title="搜索" onClick={() => void searchServer()}>🔍</button>
              </div>
              <div id="m-server-results" className="si-results">
                {serverResults === null ? (
                  <div className="none">输入关键词后点 🔍 搜索服务器地图</div>
                ) : serverResults.length === 0 ? (
                  <div className="none">无匹配地图</div>
                ) : (
                  serverResults.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={async () => {
                        try {
                          const loaded = await loadMap(m.id);
                          unlinkWork();
                          setMap(loaded, loaded.id);
                          serverDlgRef.current?.close();
                          setStatus(`已加载服务器地图 ${m.id}`);
                        } catch (err) {
                          setStatus(`加载地图失败：${err instanceof Error ? err.message : String(err)}`, 'error');
                        }
                      }}
                    >
                      {m.title}（{m.author || '?'} · {m.playerNum}人）
                    </button>
                  ))
                )}
              </div>
            </div>
          </dialog>
        </>
      ) : null}

    </div>
  );
}
