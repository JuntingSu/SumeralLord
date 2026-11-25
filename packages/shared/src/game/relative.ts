// 轴向偏移 ↔ 绝对地块（odd-r，全整数）：正向 anchor + (q,r) → index；逆向两地块 → 最小偏移。
// 与 neighborsOf / hexDistance 同一套 odd-r 换算；滚筒地图水平方向按列 wrap。
// 行越界、非滚筒地图的列越界、非法锚点一律返回 null（调用方按空值处理）。
import type { BoardGeometry } from './coord.js';
import { colOf, rowOf } from './coord.js';

/** 轴向偏移：q 为轴向列增量、r 为行增量（与 relativeTile 字面量 {q,r} 同构）。 */
export interface TileOffset {
  q: number;
  r: number;
}

/** odd-r：某行的列号 → 轴向 q 原点（奇数行右移半格）。 */
function axialOrigin(col: number, row: number): number {
  return col - ((row - (row & 1)) >> 1);
}

/** 绝对索引是否落在地图内（rows/columns 均为 0 时无地块）。 */
export function isTileIndex(index: number, geo: BoardGeometry): boolean {
  if (!Number.isInteger(index)) return false;
  return index >= 0 && index < geo.rows * geo.columns;
}

/**
 * 正向：锚点 + 轴向偏移 → 绝对地块。
 * 滚筒地图列越界按列 wrap；行越界与非滚筒地图列越界返回 null。
 */
export function tileFromOffset(
  anchor: number,
  offset: TileOffset,
  geo: BoardGeometry,
): number | null {
  if (geo.columns <= 0 || geo.rows <= 0) return null;
  if (!isTileIndex(anchor, geo)) return null;
  if (!Number.isInteger(offset.q) || !Number.isInteger(offset.r)) return null;
  const anchorRow = rowOf(anchor, geo.columns);
  const anchorQ = axialOrigin(colOf(anchor, geo.columns), anchorRow);
  const row = anchorRow + offset.r;
  if (row < 0 || row >= geo.rows) return null;
  let col = anchorQ + offset.q + ((row - (row & 1)) >> 1);
  if (col < 0 || col >= geo.columns) {
    if (!geo.cylindrical) return null;
    col = ((col % geo.columns) + geo.columns) % geo.columns;
  }
  return row * geo.columns + col;
}

/**
 * 逆向：两个绝对地块 → 最小轴向偏移（满足 tileFromOffset(anchor, offset) === tile）。
 * 滚筒地图取绝对值最小的等价 q；任一索引越界返回 null。
 */
export function offsetFromTile(
  anchor: number,
  tile: number,
  geo: BoardGeometry,
): TileOffset | null {
  if (geo.columns <= 0 || geo.rows <= 0) return null;
  if (!isTileIndex(anchor, geo) || !isTileIndex(tile, geo)) return null;
  const anchorRow = rowOf(anchor, geo.columns);
  const anchorQ = axialOrigin(colOf(anchor, geo.columns), anchorRow);
  const row = rowOf(tile, geo.columns);
  const col = colOf(tile, geo.columns);
  const r = row - anchorRow;
  let q = col - ((row - (row & 1)) >> 1) - anchorQ;
  if (geo.cylindrical) {
    // 例：q = columns-1 与 q = -1 指向同一地块，取 |q| 更小者。
    q -= Math.round(q / geo.columns) * geo.columns;
  }
  return { q, r };
}
