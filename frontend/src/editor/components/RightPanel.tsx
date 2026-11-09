// 右栏：地图信息 / 势力 / 地形 / 触发器管理。
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { collectTerrainUsage } from '@dl/shared';
import type { AssetMeta, MapFileData, MapPlayer } from '@dl/shared';
import { AI_LABELS, AI_LEVELS, FLAG_IMAGE_NUMS, flagColor, flagImage } from '../core/constants';
import { stashEditorSnapshot } from '../core/handoff';
import { useEditorStore } from '../store/editorStore';
import { TriggerManagerPanel } from '../trigger/components/TriggerManagerPanel';
import { TerrainImportDialog } from './TerrainImportDialog';

function hasTriggers(map: MapFileData): boolean {
  return Array.isArray(map.triggers) && map.triggers.length > 0;
}

function structuralConfirm(map: MapFileData, action: string): boolean {
  if (!hasTriggers(map)) return true;
  return window.confirm(
    `该地图包含 ${map.triggers?.length ?? 0} 个触发器。${action}会改变地块坐标或势力编号，可能使触发器引用失效。仍要继续吗？`,
  );
}

function Field({
  id,
  label,
  value,
  type = 'text',
  readOnly,
  onChange,
  rows,
  placeholder,
  min,
}: {
  id: string;
  label: string;
  value: string | number;
  type?: 'text' | 'number' | 'textarea';
  readOnly?: boolean;
  onChange: (value: string) => void;
  rows?: number;
  placeholder?: string;
  min?: number;
}) {
  const [local, setLocal] = useState(String(value));
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setLocal(String(value));
  }, [value]);
  const commit = (): void => onChange(local);
  if (type === 'textarea') {
    return (
      <div className="frow">
        <label>{label}</label>
        <textarea
          id={id}
          rows={rows ?? 3}
          value={local}
          readOnly={readOnly}
          className={readOnly ? 'ro' : undefined}
          onFocus={() => (focused.current = true)}
          onBlur={() => {
            focused.current = false;
            commit();
          }}
          onChange={(e) => setLocal(e.target.value)}
        />
      </div>
    );
  }
  return (
    <div className="frow">
      <label>{label}</label>
      <input
        id={id}
        type={type}
        min={min}
        value={local}
        readOnly={readOnly}
        placeholder={placeholder}
        className={readOnly ? 'ro' : undefined}
        title={readOnly ? '作者取自当前登录账号，不可修改' : undefined}
        onFocus={() => (focused.current = true)}
        onBlur={() => {
          focused.current = false;
          commit();
        }}
        onChange={(e) => setLocal(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.currentTarget.blur();
          }
        }}
      />
    </div>
  );
}

const ALL_TAGS = ['含触发器', '多人', '单人', 'PVE', 'PVP', '大图', '小图', '有剧情', '无剧情'];

function InfoTab({ hidden }: { hidden: boolean }) {
  const map = useEditorStore((s) => s.map);
  const mapVersion = useEditorStore((s) => s.mapVersion);
  const commit = useEditorStore((s) => s.commit);
  void mapVersion;
  if (!map) return null;

  const triggers = map.triggers || [];
  const hasStory = triggers.some(
    (t) =>
      Array.isArray(t.effects) &&
      t.effects.some((e) => {
        const effect = e as unknown as Record<string, unknown>;
        return effect.op === 'show_text' || effect.op === 'show_choice_text';
      }),
  );
  const area = (Number(map.row) || 0) * (Number(map.column) || 0);
  const recommended = new Set<string>();
  if (triggers.length > 0) recommended.add('含触发器');
  recommended.add((Number(map.player_num) || 1) >= 2 ? '多人' : '单人');
  recommended.add(triggers.length > 0 ? 'PVE' : 'PVP');
  recommended.add(area >= 900 ? '大图' : '小图');
  recommended.add(hasStory ? '有剧情' : '无剧情');
  const current = new Set((map.tags || []).map(String));

  const toggleTag = (tag: string): void => {
    commit((m) => {
      const tags = Array.isArray(m.tags) ? [...m.tags] : [];
      const idx = tags.indexOf(tag);
      if (idx >= 0) tags.splice(idx, 1);
      else tags.push(tag);
      m.tags = tags;
    });
  };

  return (
    <div className="tab-page" id="tab-info" hidden={hidden}>
      <Field
        id="f-title"
        label="标题"
        value={map.title}
        onChange={(v) => commit((m) => { m.title = v.trim() || m.title; })}
      />
      <Field id="f-author" label="作者" value={map.author} readOnly onChange={() => undefined} />
      <Field
        id="f-desc"
        label="描述"
        value={map.description}
        type="textarea"
        rows={3}
        onChange={(v) => commit((m) => { m.description = v; })}
      />
      <Field
        id="f-tags"
        label="标签（逗号分隔）"
        value={(map.tags || []).join(', ')}
        placeholder="2人, 1v1"
        onChange={(v) =>
          commit((m) => {
            m.tags = v.split(/[,，]/).map((t) => t.trim()).filter(Boolean);
          })
        }
      />
      <div className="tag-suggest" id="tag-suggest">
        {ALL_TAGS.map((tag) => (
          <button
            key={tag}
            type="button"
            title={recommended.has(tag) ? '系统推荐' : '可选标签'}
            className={current.has(tag) ? 'active' : undefined}
            style={recommended.has(tag) && !current.has(tag) ? { borderStyle: 'dashed' } : undefined}
            onClick={() => toggleTag(tag)}
          >
            {tag}
          </button>
        ))}
      </div>
      <Field
        id="f-total"
        label="总时长(秒)"
        type="number"
        min={0}
        value={map.online_time_settings?.total_time ?? 0}
        onChange={(v) => commit((m) => { m.online_time_settings.total_time = Math.max(0, Number(v) || 0); })}
      />
      <Field
        id="f-round"
        label="回合时长(秒)"
        type="number"
        min={0}
        value={map.online_time_settings?.round_time ?? 0}
        onChange={(v) => commit((m) => { m.online_time_settings.round_time = Math.max(0, Number(v) || 0); })}
      />
      <Field
        id="f-bonus"
        label="加时(秒)"
        type="number"
        min={0}
        value={map.online_time_settings?.time_bonus ?? 0}
        onChange={(v) => commit((m) => { m.online_time_settings.time_bonus = Math.max(0, Number(v) || 0); })}
      />
      <label className="chk">
        <input
          id="f-random"
          type="checkbox"
          checked={!!map.random_spawn}
          onChange={(e) => commit((m) => { m.random_spawn = e.target.checked; })}
        />{' '}
        随机分配势力
      </label>
      <label className="chk">
        <input
          id="f-cyl"
          type="checkbox"
          checked={!!map.cylindrical_map}
          onChange={(e) => commit((m) => { m.cylindrical_map = e.target.checked; })}
        />{' '}
        滚筒地图
      </label>
      <label className="chk">
        <input
          id="f-fog"
          type="checkbox"
          checked={!!map.fog_mode}
          onChange={(e) => commit((m) => { m.fog_mode = e.target.checked; })}
        />{' '}
        迷雾模式
      </label>
      <div className="frow">
        <label>尺寸</label>
        <span id="f-size">
          {map.row} × {map.column}
        </span>
      </div>
    </div>
  );
}

function FlagSwatch({ flag, className }: { flag: number; className: string }) {
  const url = flagImage(flag);
  return (
    <span
      className={className}
      style={
        url
          ? { backgroundImage: `url('${url}')`, backgroundSize: 'contain', backgroundPosition: 'center', backgroundColor: 'transparent' }
          : { backgroundColor: flagColor(flag) }
      }
    />
  );
}

function PlayerRow({
  player,
  onDragStart,
}: {
  player: MapPlayer;
  onDragStart: (seat: number, e: React.MouseEvent) => void;
}) {
  const commit = useEditorStore((s) => s.commit);
  const removePlayer = useEditorStore((s) => s.removePlayer);
  const map = useEditorStore((s) => s.map);
  const [name, setName] = useState(player.name);
  const [team, setTeam] = useState(player.team);
  const [flagOpen, setFlagOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => setName(player.name), [player.name]);
  useEffect(() => setTeam(player.team), [player.team]);

  useEffect(() => {
    if (!flagOpen) return;
    const onDoc = (e: MouseEvent): void => {
      if (!wrapRef.current?.contains(e.target as Node)) setFlagOpen(false);
    };
    document.addEventListener('click', onDoc);
    return () => document.removeEventListener('click', onDoc);
  }, [flagOpen]);

  const flags = [0, ...FLAG_IMAGE_NUMS];

  return (
    <div className="prow" data-seat={player.seat}>
      <button
        type="button"
        className="p-drag"
        title="按住并上下拖动，调整座次"
        onMouseDown={(e) => onDragStart(player.seat, e)}
      >
        ⇕
      </button>
      <span className="p-seat" title="座次（拖动 ⇕ 可调整）">
        {player.seat}
      </span>
      <FlagSwatch flag={player.flag} className="swatch" />
      <input
        className="p-name"
        value={name}
        placeholder="名称"
        title="势力名称"
        onChange={(e) => setName(e.target.value)}
        onBlur={() => {
          const v = name.trim() || player.name;
          setName(v);
          if (v !== player.name) commit(() => { player.name = v; });
        }}
      />
      <label className="p-num">
        队
        <input
          className="p-team"
          type="number"
          min={1}
          max={32}
          value={team}
          onChange={(e) => setTeam(Number(e.target.value))}
          onBlur={() => {
            const v = Math.max(1, Math.min(32, Math.round(team || 1)));
            setTeam(v);
            if (v !== player.team) commit(() => { player.team = v; });
          }}
        />
      </label>
      <select
        className="p-ai"
        title="电脑难度"
        value={player.computer}
        onChange={(e) => {
          const v = Number(e.target.value);
          commit(() => { player.computer = v; });
        }}
      >
        {AI_LEVELS.map((l) => (
          <option key={l} value={l}>
            {AI_LABELS[l]}
          </option>
        ))}
      </select>
      <div className="p-flag-wrap" ref={wrapRef}>
        <button type="button" className="p-flag-btn" title="选择旗帜" onClick={(e) => { e.stopPropagation(); setFlagOpen((v) => !v); }}>
          <FlagSwatch flag={player.flag} className="fprev" />
          <span className="p-flag-num">{player.flag}</span>
        </button>
        <div className="p-flag-pop" hidden={!flagOpen}>
          <div className="p-flag-head">
            <span>选择旗帜</span>
            <button type="button" className="p-flag-close" title="关闭" onClick={(e) => { e.stopPropagation(); setFlagOpen(false); }}>
              ✕
            </button>
          </div>
          <div className="p-flag-grid">
            {flags.map((f) => (
              <button
                key={f}
                type="button"
                className={`p-flag-opt${f === player.flag ? ' sel' : ''}`}
                data-flag={f}
                onClick={(e) => {
                  e.stopPropagation();
                  setFlagOpen(false);
                  commit(() => { player.flag = f; });
                }}
              >
                <FlagSwatch flag={f} className="fprev" />
                {f}
              </button>
            ))}
          </div>
        </div>
      </div>
      <button
        type="button"
        className="p-del"
        title="删除势力（战场该座次格子一并清理）"
        onClick={() => {
          if (!map) return;
          if (!structuralConfirm(map, '删除势力')) return;
          removePlayer(player.seat);
        }}
      >
        ✕
      </button>
    </div>
  );
}

function PlayersTab({ hidden }: { hidden: boolean }) {
  const map = useEditorStore((s) => s.map);
  const mapVersion = useEditorStore((s) => s.mapVersion);
  const addPlayer = useEditorStore((s) => s.addPlayer);
  const pushUndo = useEditorStore((s) => s.pushUndo);
  const moveSeat = useEditorStore((s) => s.moveSeat);
  const setStatus = useEditorStore((s) => s.setStatus);
  const dragRef = useRef<{ seat: number; startY: number; lastTarget: number; pushed: boolean } | null>(null);
  void mapVersion;
  if (!map) return null;
  const list = [...map.player_list].sort((a, b) => a.seat - b.seat);

  useEffect(() => {
    const onMove = (e: MouseEvent): void => {
      const drag = dragRef.current;
      const current = useEditorStore.getState().map;
      if (!drag || !current) return;
      const n = current.player_list.length;
      const delta = Math.round((e.clientY - drag.startY) / 26);
      const target = Math.max(1, Math.min(n, drag.seat + delta));
      if (target !== drag.lastTarget) {
        if (!drag.pushed) {
          pushUndo();
          drag.pushed = true;
        }
        drag.lastTarget = target;
        moveSeat(drag.seat, target);
        drag.seat = target;
      }
    };
    const onUp = (): void => {
      dragRef.current = null;
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [moveSeat, pushUndo]);

  return (
    <div className="tab-page" id="tab-players" hidden={hidden}>
      <button
        type="button"
        id="btn-add-player"
        className="wide"
        onClick={() => {
          if (!map) return;
          if (!structuralConfirm(map, '新增势力')) return;
          addPlayer();
          setStatus('已新增势力');
        }}
      >
        ＋ 新增势力
      </button>
      <div id="player-list">
        {list.map((p) => (
          <PlayerRow
            key={p.seat}
            player={p}
            onDragStart={(seat, e) => {
              e.preventDefault();
              dragRef.current = { seat, startY: e.clientY, lastTarget: seat, pushed: false };
            }}
          />
        ))}
      </div>
    </div>
  );
}

function TerrainsTab({ hidden }: { hidden: boolean }) {
  const map = useEditorStore((s) => s.map);
  const terrainMeta = useEditorStore((s) => s.terrainMeta);
  const removeTerrain = useEditorStore((s) => s.removeTerrain);
  const addTerrain = useEditorStore((s) => s.addTerrain);
  const setStatus = useEditorStore((s) => s.setStatus);
  const navigate = useNavigate();
  const [importOpen, setImportOpen] = useState(false);
  if (!map) return null;

  const refs = [...(map.terrain_refs ?? [])].sort((a, b) => a.slot - b.slot);
  const importedIds = new Set(refs.map((ref) => ref.asset_id));

  const viewTerrain = (ref: NonNullable<MapFileData['terrain_refs']>[number]) => {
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
    navigate(
      `/profile/assets/${encodeURIComponent(ref.asset_id)}/view?from=mapeditor&version=${ref.version}`,
    );
  };

  const deleteTerrain = (slot: number) => {
    if (!map) return;
    const usage = collectTerrainUsage(map, slot);
    const ok = window.confirm(
      `删除地形 ${slot}？\n将影响 ${usage.tiles} 个地块（改为平原）、${usage.triggers} 个地图触发器（地形参数改为平原）；后续地形编号整体 -1。`,
    );
    if (!ok) return;
    const removed = removeTerrain(slot);
    if (removed) {
      setStatus(`已删除地形 ${slot}：${removed.tiles} 个地块改为平原`);
    }
  };

  return (
    <div className="tab-page" id="tab-terrains" hidden={hidden}>
      <div id="terrain-list">
        {refs.length === 0 ? (
          <p className="trg-empty">还没有引用地形。点击下方按钮从个人/订阅地形导入。</p>
        ) : null}
        {refs.map((ref) => {
          const meta: AssetMeta | undefined = terrainMeta[ref.slot];
          const img = meta?.previewUrl ?? meta?.iconUrl;
          return (
            <div key={ref.slot} className="terrain-row" data-slot={ref.slot}>
              <span className="terrain-slot">{ref.slot}</span>
              <span className="terrain-thumb">
                {img ? (
                  <img src={img} alt={meta?.name ?? `地形 ${ref.slot}`} />
                ) : (
                  <span className="terrain-thumb-fallback">?</span>
                )}
              </span>
              <span className="terrain-main">
                <span className="terrain-name" title={meta?.name ?? '素材缺失'}>
                  {meta?.name ?? '素材缺失'}
                </span>
                <span className="terrain-author">
                  {meta?.author ?? '未知作者'} · v{ref.version}
                  {meta && !meta.published ? ' · 未发布' : ''}
                </span>
              </span>
              <span className="terrain-actions">
                <button
                  type="button"
                  className="mini"
                  title="只读查看该地形版本"
                  onClick={() => viewTerrain(ref)}
                >
                  查看
                </button>
                <button
                  type="button"
                  className="p-del"
                  title="删除地形引用并重编号"
                  onClick={() => deleteTerrain(ref.slot)}
                >
                  ✕
                </button>
              </span>
            </div>
          );
        })}
      </div>
      <button type="button" className="wide" onClick={() => setImportOpen(true)}>
        ＋ 导入地形
      </button>
      <TerrainImportDialog
        open={importOpen}
        importedIds={importedIds}
        onClose={() => setImportOpen(false)}
        onPick={(asset) => {
          const ok = addTerrain(asset);
          setStatus(ok ? `已导入地形「${asset.name}」` : '该地形已引用或槽位已满', ok ? 'ok' : 'error');
          if (ok) setImportOpen(false);
        }}
      />
    </div>
  );
}

export function RightPanel() {
  const map = useEditorStore((s) => s.map);
  const activeTab = useEditorStore((s) => s.activeTab);
  const setActiveTab = useEditorStore((s) => s.setActiveTab);
  const rightCollapsed = useEditorStore((s) => s.rightCollapsed);
  const setRightCollapsed = useEditorStore((s) => s.setRightCollapsed);
  if (!map) return null;
  return (
    <aside id="right" className={rightCollapsed ? 'collapsed' : undefined}>
      <button
        type="button"
        id="btn-collapse-right"
        className="panel-collapse"
        title={rightCollapsed ? '展开右侧栏' : '隐藏右侧栏'}
        onClick={() => setRightCollapsed(!rightCollapsed)}
      >
        {rightCollapsed ? '《' : '》'}
      </button>
      <div className="tabs">
        {(['info', 'players', 'terrains', 'triggers'] as const).map((tab) => (
          <button
            key={tab}
            type="button"
            data-tab={tab}
            className={activeTab === tab ? 'active' : ''}
            onClick={() => setActiveTab(tab)}
          >
            {tab === 'info'
              ? '地图信息'
              : tab === 'players'
                ? '势力'
                : tab === 'terrains'
                  ? '地形'
                  : '触发器'}
          </button>
        ))}
      </div>
      <InfoTab hidden={activeTab !== 'info'} />
      <PlayersTab hidden={activeTab !== 'players'} />
      <TerrainsTab hidden={activeTab !== 'terrains'} />
      <div className="tab-page" id="tab-triggers" hidden={activeTab !== 'triggers'}>
        <TriggerManagerPanel />
      </div>
    </aside>
  );
}
