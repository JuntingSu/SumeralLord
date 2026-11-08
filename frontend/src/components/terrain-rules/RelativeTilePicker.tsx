// 地形规则的相对 tile 选择器：半径 6 网格，只允许本格与当前地形的出入邻居。
import { useMemo, useState } from 'react';
import {
  normalizeRelativeTiles,
  relativeTileKey,
  type TerrainAxialOffset,
  type TerrainRelativeTile,
} from '@dl/shared';
import { HEX_R, REACH_CELLS, hexGridViewBox, hexPoints } from '../hexGrid';

const PLAIN_FILL = '#1e293b';
const CENTER_FILL = 'rgba(52, 211, 153, 0.35)';
const IN_FILL = 'rgba(79, 163, 227, 0.55)';
const OUT_FILL = 'rgba(167, 139, 250, 0.55)';
const BOTH_FILL = 'rgba(242, 193, 74, 0.55)';

interface Props {
  initial: readonly TerrainRelativeTile[];
  reachIn: readonly TerrainAxialOffset[];
  reachOut: readonly TerrainAxialOffset[];
  /** 效果多选；条件单选 */
  multiple: boolean;
  title?: string;
  onConfirm: (tiles: TerrainRelativeTile[]) => void;
  onCancel: () => void;
}

export function RelativeTilePicker({
  initial,
  reachIn,
  reachOut,
  multiple,
  title = '选择相对地块',
  onConfirm,
  onCancel,
}: Props) {
  const [selected, setSelected] = useState<Map<string, TerrainRelativeTile>>(() => {
    const map = new Map<string, TerrainRelativeTile>();
    for (const tile of initial) map.set(relativeTileKey(tile), { q: tile.q, r: tile.r });
    if (!multiple && map.size > 1) {
      const first = [...map.values()][0];
      return new Map([[relativeTileKey(first), first]]);
    }
    return map;
  });

  const inSet = useMemo(() => new Set(reachIn.map((o) => `${o.dq},${o.dr}`)), [reachIn]);
  const outSet = useMemo(() => new Set(reachOut.map((o) => `${o.dq},${o.dr}`)), [reachOut]);
  const allowed = useMemo(() => {
    const keys = new Set<string>(['0,0']);
    for (const key of inSet) keys.add(key);
    for (const key of outSet) keys.add(key);
    return keys;
  }, [inSet, outSet]);

  const view = useMemo(() => hexGridViewBox(REACH_CELLS, HEX_R), []);

  const onCellClick = (q: number, r: number) => {
    const key = `${q},${r}`;
    if (!allowed.has(key)) return;
    setSelected((prev) => {
      if (!multiple) return new Map([[key, { q, r }]]);
      const next = new Map(prev);
      if (next.has(key)) next.delete(key);
      else next.set(key, { q, r });
      return next;
    });
  };

  return (
    <div
      className="terrain-rule-editor trg-picker-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div className="trg-picker-panel">
        <div className="trg-picker-head">
          <strong>{title}</strong>
          <span>{multiple ? '可多选' : '单选'}；只能选择本格或当前地形的出入邻居</span>
          <span className="trg-legend">
            <span>
              <i style={{ backgroundColor: '#34d399' }} />
              本格
            </span>
            <span>
              <i style={{ backgroundColor: '#4fa3e3' }} />
              入邻居
            </span>
            <span>
              <i style={{ backgroundColor: '#a78bfa' }} />
              出邻居
            </span>
            <span>
              <i style={{ backgroundColor: '#f2c14a' }} />
              同时
            </span>
          </span>
        </div>

        <div className="trg-picker-grid">
          <svg
            viewBox={`${view.minX} ${view.minY} ${view.width} ${view.height}`}
            preserveAspectRatio="xMidYMid meet"
            className="h-full w-full select-none"
            role="img"
            aria-label="相对地块选择网格"
          >
            {REACH_CELLS.map((cell) => {
              const key = `${cell.q},${cell.r}`;
              const isCenter = cell.q === 0 && cell.r === 0;
              const hasIn = inSet.has(key);
              const hasOut = outSet.has(key);
              const isAllowed = allowed.has(key);
              const isSelected = selected.has(key);
              const baseFill = isCenter
                ? CENTER_FILL
                : hasIn && hasOut
                  ? BOTH_FILL
                  : hasIn
                    ? IN_FILL
                    : hasOut
                      ? OUT_FILL
                      : PLAIN_FILL;
              return (
                <g
                  key={key}
                  data-offset={key}
                  onClick={() => onCellClick(cell.q, cell.r)}
                  className={isAllowed ? 'cursor-pointer' : 'cursor-not-allowed'}
                  opacity={isAllowed ? 1 : 0.28}
                >
                  <title>{isCenter ? `本格 (0,0)` : `(${cell.q},${cell.r})`}</title>
                  <polygon
                    points={hexPoints(cell.x, cell.y, HEX_R - 1)}
                    fill={baseFill}
                    stroke={isSelected ? '#34d399' : 'rgba(15, 23, 42, 0.85)'}
                    strokeWidth={isSelected ? 3.5 : 1}
                  />
                  {isSelected ? (
                    <circle cx={cell.x} cy={cell.y + HEX_R * 0.5} r={2.6} fill="#34d399" pointerEvents="none" />
                  ) : null}
                  {isCenter ? (
                    <polygon
                      points={hexPoints(cell.x, cell.y, HEX_R - 1)}
                      fill="none"
                      stroke="#34d399"
                      strokeWidth={2}
                      pointerEvents="none"
                    />
                  ) : null}
                </g>
              );
            })}
          </svg>
        </div>

        <div className="trg-picker-foot">
          <span className="trg-selected">
            已选 {selected.size} 个：
            {[...selected.values()]
              .sort((a, b) => (a.q === b.q ? a.r - b.r : a.q - b.q))
              .map((t) => `(${t.q},${t.r})`)
              .join(' ')}
          </span>
          <div className="flex flex-none items-center gap-2">
            <button type="button" onClick={onCancel}>
              取消
            </button>
            <button
              type="button"
              className="primary"
              disabled={selected.size === 0}
              onClick={() => onConfirm(normalizeRelativeTiles([...selected.values()]))}
            >
              确认
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
