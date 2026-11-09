// 六边形几何：与旧 render.js 完全一致。
export const SQRT3 = Math.sqrt(3);

export interface HexLayout {
  size: number;
  hexW: number;
  totalW: number;
  totalH: number;
  offX: number;
  offY: number;
}

export function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function computeLayout(
  column: number,
  row: number,
  cssW: number,
  cssH: number,
  zoom: number,
  panX: number,
  panY: number,
): HexLayout {
  const baseSize = clamp(
    Math.min(cssW / ((column + 1.5) * SQRT3), cssH / ((row + 1.5) * 1.5)),
    8,
    64,
  );
  const size = baseSize * zoom;
  const hexW = SQRT3 * size;
  const totalW = SQRT3 * (column + 0.5) * size;
  const totalH = (2 + 1.5 * (row - 1)) * size;
  const offX = (cssW - totalW) / 2 + panX;
  const offY = (cssH - totalH) / 2 + panY;
  return { size, hexW, totalW, totalH, offX, offY };
}

export function centerOf(index: number, column: number, layout: HexLayout): { cx: number; cy: number } {
  const r = Math.floor(index / column);
  const col = index % column;
  const cx =
    layout.offX + layout.hexW / 2 + col * layout.hexW + (r % 2 === 1 ? layout.hexW / 2 : 0);
  const cy = layout.offY + layout.totalH - (layout.size + r * 1.5 * layout.size);
  return { cx, cy };
}

export function hexPath(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  s: number,
): void {
  ctx.beginPath();
  for (let i = 0; i < 6; i += 1) {
    const a = (Math.PI / 180) * (60 * i - 30);
    const x = cx + s * Math.cos(a);
    const y = cy + s * Math.sin(a);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

/** 像素 → 格子索引（最近格心距离 ≤ size 判定命中） */
export function pickIndex(
  x: number,
  y: number,
  column: number,
  row: number,
  layout: HexLayout,
): number {
  const r2 = layout.size * layout.size;
  let best = -1;
  let bestD = r2;
  for (let i = 0; i < row * column; i += 1) {
    const { cx, cy } = centerOf(i, column, layout);
    const dx = x - cx;
    const dy = y - cy;
    const d = dx * dx + dy * dy;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return bestD <= r2 ? best : -1;
}
