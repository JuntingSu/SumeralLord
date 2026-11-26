// Canvas 六边形渲染：平移自 mapeditor/js/render.js，视觉常量保持一致。
import type { MapFileData } from '@dl/shared';
import {
  CITY_RING,
  FLAG_IMAGE_NUMS,
  NEUTRAL_FLAG_FILES,
  TERRAIN,
  TERRAIN_IMAGE_KEYS,
  TILE_OWNER,
  flagColor,
  flagImageOwner,
} from '../core/constants';
import { terrainColor, terrainTextureUrl, type TerrainMetaMap } from '../core/terrain-display';
import { centerOf, computeLayout, hexPath, type HexLayout } from './geometry';

const FLAG_IMG_HEX_R = 100;
const FLAG_COVER = 1.02;
const TILE_SCALE = 0.96;
const BROKEN_FLAG_SCALE = 0.84;

export interface ViewState {
  zoom: number;
  panX: number;
  panY: number;
}

interface Sprite {
  img: HTMLImageElement;
}

const sprites: Record<number, Sprite | undefined> = {};
const terrainSprites: Record<number, HTMLImageElement | null | undefined> = {};
const spriteWatchers = new Set<() => void>();

export function onSpriteReady(fn: () => void): () => void {
  spriteWatchers.add(fn);
  return () => spriteWatchers.delete(fn);
}

function fireSpriteWatchers(): void {
  spriteWatchers.forEach((fn) => fn());
}

function preloadFlag(flagNum: number): void {
  if (sprites[flagNum] !== undefined) return;
  const img = new Image();
  img.src = flagImageOwner(flagNum);
  sprites[flagNum] = { img };
  img.onload = fireSpriteWatchers;
  img.onerror = fireSpriteWatchers;
}

function preloadTerrain(terrain: number, url: string | null): void {
  const existing = terrainSprites[terrain];
  if (existing && existing.src.endsWith(url ?? '')) return;
  if (!url) {
    terrainSprites[terrain] = null;
    return;
  }
  const img = new Image();
  img.src = url;
  img.onload = fireSpriteWatchers;
  img.onerror = fireSpriteWatchers;
  terrainSprites[terrain] = img;
}

/** 预载编辑器地形贴图：内置 + 当前地图引用的自定义地形 */
export function preloadEditorTerrains(meta: TerrainMetaMap): void {
  for (const t of TERRAIN_IMAGE_KEYS) preloadTerrain(t, terrainTextureUrl(t, meta));
  for (const key of Object.keys(meta)) {
    const t = Number(key);
    preloadTerrain(t, terrainTextureUrl(t, meta));
  }
}

/** 预载全部精灵：旗帜（含中立 0/255）与地形贴图 */
export function preloadAllFlags(): void {
  for (const n of FLAG_IMAGE_NUMS) preloadFlag(n);
  for (const n of Object.keys(NEUTRAL_FLAG_FILES)) preloadFlag(Number(n));
  if (!FLAG_IMAGE_NUMS.includes(8)) preloadFlag(8);
  for (const t of TERRAIN_IMAGE_KEYS) preloadTerrain(t, terrainTextureUrl(t, {}));
}

/** 归属 → 旗帜编号（野生 0 / 阻挡 255 / 未知 8） */
export function flagNumOf(map: MapFileData, owner: number): number {
  if (owner === TILE_OWNER.WILD) return 0;
  if (owner === TILE_OWNER.BLOCKER) return 255;
  if (owner >= 1 && owner <= 127) {
    const p = map.player_list.find((x) => x.seat === owner);
    return p ? p.flag : 8;
  }
  return 8;
}

function drawSoldier(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  size: number,
  flagNum: number,
  broken: boolean,
  owner: number,
): void {
  const flagScale =
    ((size * TILE_SCALE * FLAG_COVER) / FLAG_IMG_HEX_R) * (broken ? BROKEN_FLAG_SCALE : 1);
  const img = sprites[flagNum]?.img;
  if (img && img.complete && img.naturalWidth > 0) {
    const w = img.naturalWidth * flagScale;
    const h = img.naturalHeight * flagScale;
    ctx.drawImage(img, cx - w / 2, cy - h / 2, w, h);
    return;
  }
  const NEUTRAL_TONE: Record<number, string> = {
    [TILE_OWNER.WILD]: '#69433d',
    [TILE_OWNER.BLOCKER]: '#684f3f',
  };
  ctx.fillStyle = NEUTRAL_TONE[owner] ?? flagColor(flagNum) ?? '#888';
  ctx.fillRect(cx - size * 0.22, cy - size * 0.3, size * 0.44, size * 0.6);
}

function drawStrength(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  size: number,
  strength: number,
): void {
  const text = String(strength);
  ctx.font = `bold ${Math.max(10, size * 0.5)}px sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#000';
  ctx.fillText(text, cx, cy + Math.max(1, size * 0.055));
  ctx.fillStyle = '#fff';
  ctx.fillText(text, cx, cy);
}

/** 绘制主画布；返回 layout 供 tooltip/拾取使用 */
export function draw(
  ctx: CanvasRenderingContext2D,
  cssW: number,
  cssH: number,
  map: MapFileData,
  view: ViewState,
  opts: { hover?: number; terrainMeta?: TerrainMetaMap } = {},
): HexLayout {
  const { column, row, battlefield } = map;
  const layout = computeLayout(column, row, cssW, cssH, view.zoom, view.panX, view.panY);
  const hover = opts.hover ?? -1;
  const terrainMeta = opts.terrainMeta ?? {};

  // 透明底：画布舞台的底色与点阵由 CSS 提供
  ctx.clearRect(0, 0, cssW, cssH);

  for (let i = 0; i < battlefield.length; i += 1) {
    const terrain = battlefield[i][0];
    if (terrain === TERRAIN.VOID) continue;
    const { cx, cy } = centerOf(i, column, layout);
    const img = terrainSprites[terrain];
    if (img && img.complete && img.naturalWidth > 0) {
      const sc = layout.size / FLAG_IMG_HEX_R;
      const w = img.naturalWidth * sc;
      const h = img.naturalHeight * sc;
      ctx.drawImage(img, cx - w / 2, cy - h / 2, w, h);
    } else {
      hexPath(ctx, cx, cy, layout.size);
      ctx.fillStyle = terrainColor(terrain, terrainMeta);
      ctx.fill();
    }
    hexPath(ctx, cx, cy, layout.size);
    ctx.strokeStyle = 'rgba(10,15,24,0.85)';
    ctx.lineWidth = Math.max(1, layout.size * 0.035);
    ctx.stroke();
  }

  for (let i = 0; i < battlefield.length; i += 1) {
    const [terrain, o, s] = battlefield[i];
    if (s <= 0) continue;
    const { cx, cy } = centerOf(i, column, layout);
    drawSoldier(ctx, cx, cy, layout.size, flagNumOf(map, o), terrain === TERRAIN.OCEAN, o);
    drawStrength(ctx, cx, cy, layout.size, s);
  }

  for (let i = 0; i < battlefield.length; i += 1) {
    if (battlefield[i][0] !== TERRAIN.CITY) continue;
    const { cx, cy } = centerOf(i, column, layout);
    const cw = Math.max(3, layout.size * 0.09);
    hexPath(ctx, cx, cy, layout.size - cw / 2);
    ctx.strokeStyle = CITY_RING;
    ctx.lineWidth = cw;
    ctx.stroke();
  }

  if (hover >= 0) {
    const { cx, cy } = centerOf(hover, column, layout);
    hexPath(ctx, cx, cy, layout.size);
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  return layout;
}
