// 半径 6 的尖顶六边形网格几何：邻居编辑器与地形规则 tile 选择器共用。
import { REACH_RADIUS_MAX } from '@dl/shared';

export const HEX_R = 24;
export const HEX_SQRT3 = Math.sqrt(3);

export interface HexCell {
  q: number;
  r: number;
  x: number;
  y: number;
}

export function hexPoints(cx: number, cy: number, r: number): string {
  const pts: string[] = [];
  for (let i = 0; i < 6; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 3;
    pts.push(`${(cx + r * Math.cos(a)).toFixed(2)},${(cy + r * Math.sin(a)).toFixed(2)}`);
  }
  return pts.join(' ');
}

export function buildHexCells(radius = REACH_RADIUS_MAX): HexCell[] {
  const cells: HexCell[] = [];
  for (let q = -radius; q <= radius; q++) {
    for (let r = -radius; r <= radius; r++) {
      if (Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r)) > radius) continue;
      cells.push({ q, r, x: HEX_R * HEX_SQRT3 * (q + r / 2), y: HEX_R * 1.5 * r });
    }
  }
  return cells;
}

export const REACH_CELLS = buildHexCells(REACH_RADIUS_MAX);

export interface HexViewBox {
  minX: number;
  minY: number;
  width: number;
  height: number;
}

export function hexGridViewBox(cells: readonly HexCell[], r = HEX_R): HexViewBox {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const c of cells) {
    minX = Math.min(minX, c.x - (r * HEX_SQRT3) / 2);
    maxX = Math.max(maxX, c.x + (r * HEX_SQRT3) / 2);
    minY = Math.min(minY, c.y - r);
    maxY = Math.max(maxY, c.y + r);
  }
  const pad = 8;
  return {
    minX: minX - pad,
    minY: minY - pad,
    width: maxX - minX + pad * 2,
    height: maxY - minY + pad * 2,
  };
}
