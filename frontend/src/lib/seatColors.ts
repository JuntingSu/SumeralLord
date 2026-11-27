// 势力配色：8 色表覆盖地图上限（官方 map_n039dl2r 为 8 人）。
// 原来有 4 份不同长度的副本（4/6/8 色），6 色与 4 色的副本会让 7、8 号势力与前面撞色。
export const SEAT_COLORS = [
  '#e63946',
  '#457b9d',
  '#2a9d8f',
  '#e9c46a',
  '#8e44ad',
  '#d35400',
  '#16a085',
  '#c0392b',
] as const;

/** 无座位（观战/未分配）时的中性色 */
export const SEAT_COLOR_NONE = '#94a3b8';

/** 座位号（1 起）→ 颜色；未分配返回中性色 */
export function seatColor(seat: number | undefined | null): string {
  if (seat === undefined || seat === null) return SEAT_COLOR_NONE;
  return SEAT_COLORS[(seat - 1) % SEAT_COLORS.length];
}
