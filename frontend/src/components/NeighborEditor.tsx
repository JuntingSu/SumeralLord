// 半径 6 的邻居关系编辑器：中心为新地形，其余为平原。
// 两个按钮可同时选中；点击格子按“已在所有选中列表 → 全部移除，否则补进所有选中列表”切换。
import { useMemo, useState } from 'react';
import { REACH_RADIUS_MAX, axialOffsetKey, toggleReachOffset } from '@dl/shared';
import type { ReachSide, TerrainAxialOffset } from '@dl/shared';

const R = 24;
const SQRT3 = Math.sqrt(3);
const PLAIN_FILL = '#53637c';
const IN_FILL = 'rgba(79, 163, 227, 0.55)';
const OUT_FILL = 'rgba(167, 139, 250, 0.55)';
const BOTH_FILL = 'rgba(242, 193, 74, 0.55)';

interface Props {
  initialReachIn: TerrainAxialOffset[];
  initialReachOut: TerrainAxialOffset[];
  /** 中心地形贴图（data URL 或 static URL）；为空时用 centerColor */
  centerSrc: string | null;
  centerColor?: string;
  onSave: (lists: { reach_in: TerrainAxialOffset[]; reach_out: TerrainAxialOffset[] }) => void;
  onCancel: () => void;
}

interface Cell {
  q: number;
  r: number;
  x: number;
  y: number;
}

function hexPoints(cx: number, cy: number, r: number): string {
  const pts: string[] = [];
  for (let i = 0; i < 6; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 3;
    pts.push(`${(cx + r * Math.cos(a)).toFixed(2)},${(cy + r * Math.sin(a)).toFixed(2)}`);
  }
  return pts.join(' ');
}

function buildCells(): Cell[] {
  const cells: Cell[] = [];
  for (let q = -REACH_RADIUS_MAX; q <= REACH_RADIUS_MAX; q++) {
    for (let r = -REACH_RADIUS_MAX; r <= REACH_RADIUS_MAX; r++) {
      if (Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r)) > REACH_RADIUS_MAX) continue;
      cells.push({ q, r, x: R * SQRT3 * (q + r / 2), y: R * 1.5 * r });
    }
  }
  return cells;
}

const CELLS = buildCells();

export function NeighborEditor({
  initialReachIn,
  initialReachOut,
  centerSrc,
  centerColor,
  onSave,
  onCancel,
}: Props) {
  const [reachIn, setReachIn] = useState<TerrainAxialOffset[]>(initialReachIn);
  const [reachOut, setReachOut] = useState<TerrainAxialOffset[]>(initialReachOut);
  const [modes, setModes] = useState({ in: true, out: true });

  const inSet = useMemo(() => new Set(reachIn.map(axialOffsetKey)), [reachIn]);
  const outSet = useMemo(() => new Set(reachOut.map(axialOffsetKey)), [reachOut]);

  const view = useMemo(() => {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const c of CELLS) {
      minX = Math.min(minX, c.x - (R * SQRT3) / 2);
      maxX = Math.max(maxX, c.x + (R * SQRT3) / 2);
      minY = Math.min(minY, c.y - R);
      maxY = Math.max(maxY, c.y + R);
    }
    const pad = 8;
    return {
      minX: minX - pad,
      minY: minY - pad,
      width: maxX - minX + pad * 2,
      height: maxY - minY + pad * 2,
    };
  }, []);

  const toggleMode = (side: ReachSide) => {
    setModes((m) => ({ ...m, [side]: !m[side] }));
  };

  const onCellClick = (q: number, r: number) => {
    if (q === 0 && r === 0) return;
    const selected: ReachSide[] = [
      ...(modes.in ? (['in'] as const) : []),
      ...(modes.out ? (['out'] as const) : []),
    ];
    if (selected.length === 0) return;
    const next = toggleReachOffset({ reach_in: reachIn, reach_out: reachOut }, { dq: q, dr: r }, selected);
    setReachIn(next.reach_in);
    setReachOut(next.reach_out);
  };

  const hexW = R * SQRT3;
  const hexH = R * 2;

  return (
    <div className="flex h-full min-h-0 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          aria-pressed={modes.in}
          onClick={() => toggleMode('in')}
          className={`rounded px-3 py-1.5 text-sm ${
            modes.in ? 'bg-sky-600 text-white' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
          }`}
        >
          设置入邻居
        </button>
        <button
          type="button"
          aria-pressed={modes.out}
          onClick={() => toggleMode('out')}
          className={`rounded px-3 py-1.5 text-sm ${
            modes.out ? 'bg-violet-600 text-white' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
          }`}
        >
          设置出邻居
        </button>
        <span className="text-xs text-slate-500">
          点击平原格切换；两个按钮可同时选中
        </span>
        <span className="ml-auto flex items-center gap-3 text-[11px] text-slate-400">
          <span className="flex items-center gap-1">
            <i className="inline-block h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: '#4fa3e3' }} />
            入
          </span>
          <span className="flex items-center gap-1">
            <i className="inline-block h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: '#a78bfa' }} />
            出
          </span>
          <span className="flex items-center gap-1">
            <i className="inline-block h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: '#f2c14a' }} />
            同时
          </span>
        </span>
      </div>

      <div className="min-h-0 flex-1 overflow-hidden rounded-lg border border-slate-700 bg-slate-950">
        <svg
          viewBox={`${view.minX} ${view.minY} ${view.width} ${view.height}`}
          preserveAspectRatio="xMidYMid meet"
          className="h-full w-full select-none"
          role="img"
          aria-label="邻居关系编辑网格"
        >
          <defs>
            <clipPath id="neighbor-center-clip">
              <polygon points={hexPoints(0, 0, R - 1)} />
            </clipPath>
          </defs>
          {CELLS.map((c) => {
            const key = `${c.q},${c.r}`;
            const isCenter = c.q === 0 && c.r === 0;
            const hasIn = inSet.has(key);
            const hasOut = outSet.has(key);
            const fill = isCenter
              ? centerColor ?? PLAIN_FILL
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
                data-offset={`${c.q},${c.r}`}
                onClick={() => onCellClick(c.q, c.r)}
                className={isCenter ? '' : 'cursor-pointer'}
              >
                <title>{isCenter ? '新地形' : `(dq ${c.q}, dr ${c.r})`}</title>
                <polygon
                  points={hexPoints(c.x, c.y, R - 1)}
                  fill={fill}
                  stroke={isCenter ? '#34d399' : 'rgba(15, 23, 42, 0.85)'}
                  strokeWidth={isCenter ? 2.5 : 1}
                />
                {isCenter && centerSrc ? (
                  <image
                    href={centerSrc}
                    x={c.x - hexW / 2}
                    y={c.y - hexH / 2}
                    width={hexW}
                    height={hexH}
                    preserveAspectRatio="xMidYMid meet"
                    pointerEvents="none"
                    clipPath="url(#neighbor-center-clip)"
                  />
                ) : null}
                {isCenter ? (
                  <polygon
                    points={hexPoints(c.x, c.y, R - 1)}
                    fill="none"
                    stroke="#34d399"
                    strokeWidth={2.5}
                    pointerEvents="none"
                  />
                ) : null}
                {hasIn || hasOut ? (
                  <circle
                    cx={c.x}
                    cy={c.y + R * 0.52}
                    r={2.2}
                    fill={hasIn && hasOut ? '#f2c14a' : hasIn ? '#7cc4f5' : '#c4b5fd'}
                    pointerEvents="none"
                  />
                ) : null}
              </g>
            );
          })}
        </svg>
      </div>

      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-slate-500">
          入 {reachIn.length} 个 · 出 {reachOut.length} 个
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="rounded bg-slate-700 px-4 py-2 text-sm text-slate-200 hover:bg-slate-600"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => onSave({ reach_in: reachIn, reach_out: reachOut })}
            className="rounded bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-500"
          >
            保存
          </button>
        </div>
      </div>
    </div>
  );
}
