// 尖顶六边形裁剪的共享几何与绘制：皮肤工坊与地形贴图编辑器共用。
// 输出规格与本地旗帜/地形贴图一致：192×216、外接圆 R=100、居中。

export const HEX_OUTPUT_WIDTH = 192;
export const HEX_OUTPUT_HEIGHT = 216;
export const HEX_OUTPUT_RADIUS = 100;

/** 组合附图：4:3 矩形裁切输出 */
export const RECT_OUTPUT_WIDTH = 480;
export const RECT_OUTPUT_HEIGHT = 360;
export const RECT_OUTPUT_ASPECT = 4 / 3;

export interface CropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface CropView {
  scale: number;
  offset: { x: number; y: number };
  viewW: number;
  viewH: number;
  hexR: number;
  rect?: CropRect | null;
}

/** 预览容器内最大的 4:3（或指定比例）矩形，居中并留边距 */
export function previewRect(
  containerW: number,
  containerH: number,
  aspect = RECT_OUTPUT_ASPECT,
): CropRect {
  const margin = 24;
  const maxW = Math.max(1, containerW - margin * 2);
  const maxH = Math.max(1, containerH - margin * 2);
  let w = maxW;
  let h = w / aspect;
  if (h > maxH) {
    h = maxH;
    w = h * aspect;
  }
  return { x: (containerW - w) / 2, y: (containerH - h) / 2, w, h };
}

/** cover 铺满矩形裁切框（矩形模式的新图/容器尺寸重置） */
export function fitImageToRect(
  img: HTMLImageElement,
  rect: CropRect,
): { scale: number; offset: { x: number; y: number } } {
  const s = Math.max(rect.w / img.naturalWidth, rect.h / img.naturalHeight);
  return {
    scale: s,
    offset: {
      x: rect.x + rect.w / 2 - (img.naturalWidth * s) / 2,
      y: rect.y + rect.h / 2 - (img.naturalHeight * s) / 2,
    },
  };
}

/** 预览容器内的六边形半径（与皮肤工坊一致） */
export function previewHexRadius(containerW: number, containerH: number): number {
  return Math.max(60, Math.min(containerW, containerH) * 0.4);
}

/** 尖顶正六边形路径（不调用 beginPath，调用方管理路径生命周期） */
export function hexPath(c: CanvasRenderingContext2D, cx: number, cy: number, r: number): void {
  for (let i = 0; i < 6; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 3;
    const x = cx + r * Math.cos(a);
    const y = cy + r * Math.sin(a);
    if (i === 0) c.moveTo(x, y);
    else c.lineTo(x, y);
  }
  c.closePath();
}

export function drawCheckerboard(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number): void {
  const s = 12;
  c.fillStyle = '#1a1d24';
  c.fillRect(x, y, w, h);
  c.fillStyle = '#232733';
  for (let r = 0; r < Math.ceil(h / s); r++) {
    for (let col = 0; col < Math.ceil(w / s); col++) {
      if ((r + col) % 2 === 0) c.fillRect(x + col * s, y + r * s, s, s);
    }
  }
}

/** cover 铺满六边形包围盒（新图载入/容器尺寸变化时重置取景） */
export function fitImageToHex(
  img: HTMLImageElement,
  containerW: number,
  containerH: number,
  hexR: number,
): { scale: number; offset: { x: number; y: number } } {
  const sx = (hexR * Math.sqrt(3)) / img.naturalWidth;
  const sy = (hexR * 2) / img.naturalHeight;
  const s = Math.max(sx, sy);
  return {
    scale: s,
    offset: { x: (containerW - img.naturalWidth * s) / 2, y: (containerH - img.naturalHeight * s) / 2 },
  };
}

/** 把当前取景重投影到 192×216 输出画布（六边形裁剪 + 可选深色内描边） */
export function renderHexCrop(
  ctx: CanvasRenderingContext2D,
  img: CanvasImageSource,
  view: CropView,
  opts: { width?: number; height?: number; hexRadius?: number; innerStroke?: boolean } = {},
): void {
  const width = opts.width ?? HEX_OUTPUT_WIDTH;
  const height = opts.height ?? HEX_OUTPUT_HEIGHT;
  const outR = opts.hexRadius ?? HEX_OUTPUT_RADIUS;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.save();
  ctx.beginPath();
  hexPath(ctx, width / 2, height / 2, outR);
  ctx.clip();
  const ratio = outR / view.hexR;
  const s = view.scale * ratio;
  const tx = (view.offset.x - view.viewW / 2) * ratio + width / 2;
  const ty = (view.offset.y - view.viewH / 2) * ratio + height / 2;
  ctx.setTransform(s, 0, 0, s, tx, ty);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0);
  if (opts.innerStroke) {
    // 复位为单位变换后在裁剪内描边 → 仅内侧可见
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.beginPath();
    hexPath(ctx, width / 2, height / 2, outR);
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.45)';
    ctx.lineWidth = 6;
    ctx.stroke();
  }
  ctx.restore();
}

/** 把当前取景重投影到 480×360（4:3）矩形输出画布 */
export function renderRectCrop(
  ctx: CanvasRenderingContext2D,
  img: CanvasImageSource,
  view: { scale: number; offset: { x: number; y: number }; rect: CropRect },
  opts: { width?: number; height?: number } = {},
): void {
  const width = opts.width ?? RECT_OUTPUT_WIDTH;
  const height = opts.height ?? RECT_OUTPUT_HEIGHT;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, width, height);
  const sx = (view.rect.x - view.offset.x) / view.scale;
  const sy = (view.rect.y - view.offset.y) / view.scale;
  const sw = view.rect.w / view.scale;
  const sh = view.rect.h / view.scale;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, width, height);
}
