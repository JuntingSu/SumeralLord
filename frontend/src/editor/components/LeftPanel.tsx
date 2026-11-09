// 左栏：工具、画笔、随机生成、脚本面板。
import { useState, type ReactNode } from 'react';
import {
  SYM_COLUMN_RANGE,
  SYM_ROW_RANGE,
  generateSymMap,
} from '@dl/shared';
import {
  OWNER_COLORS,
  OWNER_LABELS,
  OWNER_ORDER,
  flagColor,
} from '../core/constants';
import {
  terrainColor,
  terrainLabel,
  terrainOrder,
  terrainThumbUrl,
} from '../core/terrain-display';
import { defaultAuthor, randomId } from '../core/map';
import { generate, type GeneratorMode } from '../core/generator';
import { useEditorStore } from '../store/editorStore';

function normalizeSymSize(value: number, min: number, max: number): number {
  let n = Math.round(value || min);
  n = Math.max(min, Math.min(max, n));
  if (n % 2 === 0) n = n + 1 <= max ? n + 1 : n - 1;
  return n;
}

export function LeftPanel({ scriptPanel }: { scriptPanel: ReactNode }) {
  const tool = useEditorStore((s) => s.tool);
  const brush = useEditorStore((s) => s.brush);
  const terrainMeta = useEditorStore((s) => s.terrainMeta);
  const leftCollapsed = useEditorStore((s) => s.leftCollapsed);
  const map = useEditorStore((s) => s.map);
  const mapVersion = useEditorStore((s) => s.mapVersion);
  const setTool = useEditorStore((s) => s.setTool);
  const setBrush = useEditorStore((s) => s.setBrush);
  const setLeftCollapsed = useEditorStore((s) => s.setLeftCollapsed);
  const setMap = useEditorStore((s) => s.setMap);
  const unlinkWork = useEditorStore((s) => s.unlinkWork);
  const setStatus = useEditorStore((s) => s.setStatus);

  const [genRow, setGenRow] = useState(9);
  const [genCol, setGenCol] = useState(11);
  const [genPlayers, setGenPlayers] = useState(2);
  const [genMode, setGenMode] = useState<GeneratorMode>('plain');
  const [symAxis, setSymAxis] = useState(false);
  const [symCenter, setSymCenter] = useState(false);
  void mapVersion;

  const modeClass = tool === 'script' ? 'mode-script' : tool === 'random' ? 'mode-random' : 'mode-paint';
  const ownerItems = [
    ...OWNER_ORDER.map((o) => ({
      value: o,
      label: OWNER_LABELS[o],
      color: OWNER_COLORS[o],
      text: OWNER_LABELS[o],
    })),
    ...(map?.player_list || []).map((p) => ({
      value: p.seat,
      label: `势力${p.seat} ${p.name}`,
      color: flagColor(p.flag),
      text: `P${p.seat}`,
    })),
  ];

  const symmetry = symAxis ? 'axis' : symCenter ? 'center' : null;

  const doGenerate = (): void => {
    if (symmetry) {
      const row = normalizeSymSize(genRow, SYM_ROW_RANGE.min, SYM_ROW_RANGE.max);
      const column = normalizeSymSize(genCol, SYM_COLUMN_RANGE.min, SYM_COLUMN_RANGE.max);
      setGenRow(row);
      setGenCol(column);
      try {
        const res = generateSymMap({ row, column, symmetry, id: randomId() });
        res.map.author = defaultAuthor();
        unlinkWork();
        setMap(res.map, res.id);
        setStatus(
          `已生成${symmetry === 'axis' ? '轴对称' : '中心对称'} 1v1 地图（${row}×${column}，出生点距离 ${res.spawnDistance}）`,
        );
      } catch (err) {
        setStatus(`生成失败：${err instanceof Error ? err.message : String(err)}`, 'error');
      }
      return;
    }
    const opts = {
      row: Math.max(3, Math.min(30, Math.round(genRow || 9))),
      column: Math.max(3, Math.min(40, Math.round(genCol || 11))),
      playerNum: Math.max(1, Math.min(8, Math.round(genPlayers || 2))),
      mode: genMode,
    };
    const m = generate(opts);
    m.author = defaultAuthor();
    unlinkWork();
    setMap(m, randomId());
    setStatus(`已生成随机地图（${opts.row}×${opts.column}，${opts.playerNum} 势力）`);
  };

  return (
    <aside id="left" className={`${modeClass}${leftCollapsed ? ' collapsed' : ''}`}>
      <button
        type="button"
        id="btn-collapse-left"
        className="panel-collapse"
        title={leftCollapsed ? '展开左侧栏' : '隐藏左侧栏'}
        onClick={() => setLeftCollapsed(!leftCollapsed)}
      >
        {leftCollapsed ? '》' : '《'}
      </button>
      <section className="panel">
        <h3>工具</h3>
        <div className="tools">
          <button type="button" data-tool="paint" className={tool === 'paint' ? 'active' : ''} onClick={() => setTool('paint')}>
            ✏️ 涂刷
          </button>
          <button
            type="button"
            data-tool="pan"
            title="拖动地图；单击地块按当前画笔落笔"
            className={tool === 'pan' ? 'active' : ''}
            onClick={() => setTool('pan')}
          >
            ✋ 拖动
          </button>
          <button
            type="button"
            data-tool="script"
            id="btn-script"
            title="为地图增加事件响应规则"
            className={tool === 'script' ? 'active' : ''}
            onClick={() => setTool('script')}
          >
            📜 脚本
          </button>
          <button
            type="button"
            data-tool="random"
            title="随机生成地图"
            className={tool === 'random' ? 'active' : ''}
            onClick={() => setTool('random')}
          >
            🎲 随机
          </button>
        </div>
      </section>

      <section className="panel" id="brush-panel">
        <h3>画笔</h3>
        <div id="brush-mode" className="seg">
          {(['all', 'terrain', 'strength'] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              data-mode={mode}
              className={brush.mode === mode ? 'active' : ''}
              onClick={() => setBrush({ mode })}
            >
              {mode === 'all' ? '全部' : mode === 'terrain' ? '仅地形' : '仅兵力'}
            </button>
          ))}
        </div>
        <div className="sub" id="terrain-palette">
          <h4>地形</h4>
          <div className="palette">
            {terrainOrder(map).map((t) => {
              const thumb = terrainThumbUrl(t, terrainMeta);
              return (
                <button
                  key={t}
                  type="button"
                  className={`pal${brush.terrain === t ? ' active' : ''}`}
                  title={`${terrainLabel(t, terrainMeta)}（${t}）`}
                  style={{
                    backgroundColor: thumb ? undefined : terrainColor(t, terrainMeta),
                    backgroundImage: thumb ? `url(${thumb})` : undefined,
                    backgroundSize: 'contain',
                    backgroundPosition: 'center',
                    backgroundRepeat: 'no-repeat',
                  }}
                  onClick={() => setBrush({ terrain: t })}
                >
                  <span>{terrainLabel(t, terrainMeta)}</span>
                </button>
              );
            })}
          </div>
        </div>
        <div className="sub" id="owner-palette">
          <h4>归属</h4>
          <div className="palette">
            {ownerItems.map((it) => (
              <button
                key={it.value}
                type="button"
                className={`pal${brush.owner === it.value ? ' active' : ''}`}
                title={it.label}
                style={{ background: it.color }}
                onClick={() => setBrush({ owner: it.value })}
              >
                <span>{it.text}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="sub" id="strength-row">
          <h4>兵力</h4>
          <div className="strength-controls">
            <input
              id="strength-input"
              type="range"
              min={0}
              max={255}
              value={brush.strength}
              onChange={(e) => {
                const v = Math.max(0, Math.min(255, Math.round(Number(e.target.value) || 0)));
                setBrush({ strength: v });
              }}
            />
            <input
              id="strength-number"
              type="number"
              min={0}
              max={255}
              value={brush.strength}
              title="直接输入兵力数值（0-255）"
              onChange={(e) => {
                const v = Math.max(0, Math.min(255, Math.round(Number(e.target.value) || 0)));
                setBrush({ strength: v });
              }}
            />
          </div>
        </div>
        <p className="hint">山地/虚空不可驻兵；无主格兵力强制为 0；野生/阻挡可驻兵（中立兵）。</p>
        <p className="hint">拖动模式下单击地块，也会按当前画笔落笔。</p>
      </section>

      <section className="panel" id="script-panel">
        {scriptPanel}
      </section>

      <section className="panel" id="gen-panel">
        <h3>随机生成</h3>
        <div className="frow">
          <label>行</label>
          <input
            id="gen-row"
            type="number"
            min={symmetry ? SYM_ROW_RANGE.min : 3}
            max={symmetry ? SYM_ROW_RANGE.max : 30}
            step={symmetry ? 2 : 1}
            value={genRow}
            onChange={(e) => setGenRow(Number(e.target.value))}
          />
        </div>
        <div className="frow">
          <label>列</label>
          <input
            id="gen-col"
            type="number"
            min={symmetry ? SYM_COLUMN_RANGE.min : 3}
            max={symmetry ? SYM_COLUMN_RANGE.max : 40}
            step={symmetry ? 2 : 1}
            value={genCol}
            onChange={(e) => setGenCol(Number(e.target.value))}
          />
        </div>
        <div className="frow">
          <label>势力</label>
          <input
            id="gen-players"
            type="number"
            min={1}
            max={8}
            value={symmetry ? 2 : genPlayers}
            disabled={!!symmetry}
            onChange={(e) => setGenPlayers(Number(e.target.value))}
          />
        </div>
        <div className="frow">
          <label>模式</label>
          <select id="gen-mode" value={genMode} onChange={(e) => setGenMode(e.target.value as GeneratorMode)}>
            <option value="plain">均衡</option>
            <option value="random">破碎</option>
            <option value="river">河谷</option>
            <option value="pvp">对局</option>
          </select>
        </div>
        <div className="frow">
          <label>平衡</label>
          <div className="sym-opts">
            <label className="chk">
              <input
                type="checkbox"
                id="gen-sym-axis"
                checked={symAxis}
                onChange={(e) => {
                  setSymAxis(e.target.checked);
                  if (e.target.checked) setSymCenter(false);
                }}
              />{' '}
              轴对称平衡
            </label>
            <label className="chk">
              <input
                type="checkbox"
                id="gen-sym-center"
                checked={symCenter}
                onChange={(e) => {
                  setSymCenter(e.target.checked);
                  if (e.target.checked) setSymAxis(false);
                }}
              />{' '}
              中心对称平衡
            </label>
          </div>
        </div>
        <p className="hint">
          开启平衡后势力固定为 2 人，尺寸按对称算法限制为奇数（行 9-13 / 列 9-17），生成时使用多人模式的随机
          1v1 对称地图算法。
        </p>
        <button type="button" id="btn-generate" className="wide" onClick={doGenerate}>
          🎲 生成随机地图
        </button>
      </section>
    </aside>
  );
}
