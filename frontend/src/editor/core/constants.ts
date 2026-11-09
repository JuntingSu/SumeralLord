// 地图编辑器常量：地形/归属/AI/旗帜/颜色。
// 地形与归属枚举直接复用 @dl/shared，避免与游戏规则分叉。
import { AI_LEVEL_LABEL, TERRAIN, TILE_OWNER } from '@dl/shared';

export { TERRAIN, TILE_OWNER };

export const TERRAIN_LABELS: Record<number, string> = {
  [TERRAIN.PLAIN]: '平原',
  [TERRAIN.CITY]: '据点',
  [TERRAIN.OCEAN]: '海洋',
  [TERRAIN.MOUNTAIN]: '山地',
  [TERRAIN.VOID]: '虚空',
};

/** 与 static/terrain 贴图主色一致（虚空完全透明，仅作调色板色块） */
export const TERRAIN_COLORS: Record<number, string> = {
  [TERRAIN.PLAIN]: '#53637c',
  [TERRAIN.CITY]: '#d4a017',
  [TERRAIN.OCEAN]: '#4fa3e3',
  [TERRAIN.MOUNTAIN]: '#434f63',
  [TERRAIN.VOID]: 'transparent',
};

/** 地形贴图文件名（static/terrain/terrain_{name}.png；虚空无贴图） */
const TERRAIN_IMAGE_FILES: Record<number, string> = {
  [TERRAIN.PLAIN]: 'plain',
  [TERRAIN.CITY]: 'city',
  [TERRAIN.OCEAN]: 'ocean',
  [TERRAIN.MOUNTAIN]: 'mountain',
};

export const TERRAIN_IMAGE_KEYS = Object.keys(TERRAIN_IMAGE_FILES).map(Number);

export function terrainImage(terrain: number): string | null {
  const name = TERRAIN_IMAGE_FILES[terrain];
  return name ? `/static/terrain/terrain_${name}.png` : null;
}

/** 据点金环 */
export const CITY_RING = '#f2c14a';

/** 工具调色板顺序（绝不含已废弃的 2） */
export const TERRAIN_ORDER = [TERRAIN.PLAIN, TERRAIN.CITY, TERRAIN.OCEAN, TERRAIN.MOUNTAIN, TERRAIN.VOID];

export const OWNER_LABELS: Record<number, string> = {
  [TILE_OWNER.EMPTY]: '无主',
  [TILE_OWNER.WILD]: '野生',
  [TILE_OWNER.BLOCKER]: '阻挡',
};

export const OWNER_COLORS: Record<number, string> = {
  [TILE_OWNER.WILD]: '#dc2626',
  [TILE_OWNER.EMPTY]: '#9e9e9e',
  [TILE_OWNER.BLOCKER]: '#6b7280',
};

export const OWNER_ORDER = [TILE_OWNER.EMPTY, TILE_OWNER.WILD, TILE_OWNER.BLOCKER];

export const AI_LEVELS = [1, 2, 3, 255];
export const AI_LABELS: Record<number, string> = AI_LEVEL_LABEL;

export const SEAT_COLORS = ['#e63946', '#457b9d', '#2a9d8f', '#e9c46a'];

/** 全断地形：不可存在兵、不可通过 */
export const NO_SOLDIER_TERRAIN = new Set<number>([TERRAIN.MOUNTAIN, TERRAIN.VOID]);

export const DEFAULT_STRENGTH = 5;

/** 有图片的旗帜编号（1..30；断兵不单独出图，绘制时等比缩小） */
export const FLAG_IMAGE_NUMS = Array.from({ length: 30 }, (_, i) => i + 1);

export function flagImage(flag: number): string {
  return FLAG_IMAGE_NUMS.includes(flag) ? `/static/flags/flag_${flag}.png` : '';
}

/** 中立势力专属旗文件（owner 0/255 → flag_wild / flag_blocker） */
export const NEUTRAL_FLAG_FILES: Record<number, string> = {
  [TILE_OWNER.WILD]: 'wild',
  [TILE_OWNER.BLOCKER]: 'blocker',
};

export function flagImageOwner(flag: number): string {
  const name = NEUTRAL_FLAG_FILES[flag];
  return name ? `/static/flags/flag_${name}.png` : flagImage(flag);
}

/** 旗帜编号 → 颜色（黄金角 HSL，确定性） */
export function flagColor(flag: number): string {
  const special: Record<number, string> = {
    [TILE_OWNER.WILD]: '#dc2626',
    [TILE_OWNER.EMPTY]: '#a0a0a0',
    [TILE_OWNER.BLOCKER]: '#6b7280',
  };
  if (flag in special) return special[flag];
  const hue = (flag * 137.508) % 360;
  const sat = 62 + (flag % 4) * 6;
  const light = 46 + (Math.floor(flag / 7) % 3) * 4;
  return `hsl(${hue.toFixed(1)}, ${sat}%, ${light}%)`;
}

export function seatColor(seat: number): string {
  return SEAT_COLORS[(seat - 1) % SEAT_COLORS.length];
}

export const DEFAULT_SERVER = 'http://127.0.0.1:3000';

export function esc(s: unknown): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string,
  );
}
