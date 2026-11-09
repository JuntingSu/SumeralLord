// 顶栏：新建/导入/服务器搜索/保存作品/导出/PVE。
import { useRef, useState } from 'react';
import type { MapMeta } from '@dl/shared';
import { searchMaps, loadMap } from '../core/io';
import { useEditorStore } from '../store/editorStore';

interface Props {
  onBack: () => void;
  onNew: () => void;
  onMapCode: () => void;
  onExport: () => void;
  onSaveWork: () => void;
  onPve: (test: boolean) => void;
  onOpenFile: (file: File) => void;
}

function formatTime(ts: number | null): string {
  if (!ts) return '尚未自动同步';
  const d = new Date(ts);
  return d.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function Topbar({ onBack, onNew, onMapCode, onExport, onSaveWork, onPve, onOpenFile }: Props) {
  const status = useEditorStore((s) => s.status);
  const work = useEditorStore((s) => s.work);
  const mapVersion = useEditorStore((s) => s.mapVersion);
  const setMap = useEditorStore((s) => s.setMap);
  const unlinkWork = useEditorStore((s) => s.unlinkWork);
  const isWorkDirty = useEditorStore((s) => s.isWorkDirty);
  const setStatus = useEditorStore((s) => s.setStatus);
  const dirty = work ? isWorkDirty() : false;
  void mapVersion;

  const fileRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<MapMeta[] | null>(null);
  const [searching, setSearching] = useState(false);

  const doSearch = async (): Promise<void> => {
    setSearching(true);
    try {
      const list = await searchMaps(query);
      setResults(list);
      setStatus(list.length ? `找到 ${list.length} 张匹配地图` : '没有匹配的服务器地图');
    } catch (err) {
      setResults([]);
      setStatus(`搜索地图失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setSearching(false);
    }
  };

  const pick = async (id: string): Promise<void> => {
    setResults(null);
    try {
      const map = await loadMap(id);
      unlinkWork();
      setMap(map, map.id);
      setStatus(`已加载服务器地图 ${id}`);
    } catch (err) {
      setStatus(`加载地图失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  return (
    <header id="topbar">
      <div className="brand">
        🗺 数字领主 · 地图编辑器{' '}
        <a
          id="btn-back-lobby"
          href="/modes"
          className="back"
          onClick={(e) => {
            e.preventDefault();
            onBack();
          }}
        >
          ← 返回模式选择
        </a>
      </div>
      <div className="grp">
        <button type="button" id="btn-new" title="新建地图" onClick={onNew}>
          新建
        </button>
        <button type="button" id="btn-open" title="从本地 JSON 文件导入编辑" onClick={() => fileRef.current?.click()}>
          📂 本地导入
        </button>
        <input
          ref={fileRef}
          type="file"
          id="file-open"
          accept=".json,application/json"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) onOpenFile(file);
          }}
        />
        <button type="button" id="btn-mapcode" title="从地图码（base64）导入编辑" onClick={onMapCode}>
          🎴 地图码导入
        </button>
        <div id="server-search-wrap">
          <input
            id="server-map-search"
            size={20}
            placeholder="搜索服务器地图"
            title="按标题/作者/简介/标签搜索"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void doSearch();
              else if (e.key === 'Escape') setResults(null);
            }}
          />
          <button type="button" id="btn-server-search" title="按标题/作者/简介/标签搜索服务器地图" onClick={() => void doSearch()}>
            {searching ? '…' : '🔍'}
          </button>
          <div id="server-map-results" hidden={results === null}>
            {results === null ? null : results.length === 0 ? (
              <div className="none">无匹配地图</div>
            ) : (
              results.map((m) => (
                <button key={m.id} type="button" title={m.id} onClick={() => void pick(m.id)}>
                  {m.title}（{m.author || '?'} · {m.playerNum}人）
                </button>
              ))
            )}
          </div>
        </div>
      </div>
      <div className="grp">
        <button type="button" id="btn-save-work" title="保存到我的作品" onClick={onSaveWork}>
          💾 保存为我的作品
        </button>
        {work ? (
          <span id="work-status" className={`work-status${dirty ? ' dirty' : ''}`}>
            {dirty ? '有未同步更改' : `已同步 ${formatTime(work.lastSyncedAt)}`}
          </span>
        ) : null}
        <button type="button" id="btn-export" title="导出为 JSON 文件下载" onClick={onExport}>
          📥 导出 JSON
        </button>
        <button type="button" id="btn-pve-play" title="把当前地图带到 PVE 房间（不保存到服务器）" onClick={() => onPve(false)}>
          🎮 PVE游玩
        </button>
        <button
          type="button"
          id="btn-pve-test"
          title="把当前地图带到 PVE 房间测试；返回时把当前 PVE 地图带回编辑器"
          onClick={() => onPve(true)}
        >
          🧪 测试
        </button>
      </div>
      <div id="status" className={`status ${status.kind === 'error' ? 'error' : status.kind === 'ok' && status.text !== '就绪' ? 'ok' : ''}`}>
        {status.text}
      </div>
    </header>
  );
}
