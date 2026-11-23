// 参数 chip 宽度：canvas 测宽，默认 6ch 上限，超限省略号。
import { useMemo } from 'react';

export const DEFAULT_FONT = '12px "Microsoft YaHei", "PingFang SC", "Segoe UI", sans-serif';

export interface FitWidthOptions {
  /** 上限 ch，默认 6 */
  maxCh?: number;
  /** 下限 ch，默认 2 */
  minCh?: number;
  /** select 箭头/边框额外像素，默认 0 */
  extra?: number;
  /** 直接给最大像素（path/list 覆盖） */
  maxPx?: number;
  /** 直接给最小像素 */
  minPx?: number;
  font?: string;
}

let measureCanvas: CanvasRenderingContext2D | null | undefined;

function context2d(): CanvasRenderingContext2D | null {
  if (measureCanvas !== undefined) return measureCanvas;
  try {
    const canvas = document.createElement('canvas');
    measureCanvas = canvas.getContext('2d');
  } catch {
    measureCanvas = null;
  }
  return measureCanvas;
}

/** 粗略兜底：CJK 按 1 个字宽，其它按 0.55。 */
function fallbackMeasure(text: string, fontPx: number): number {
  let width = 0;
  for (const char of text) {
    width += /[\u3000-\u9fff\uff00-\uffef]/.test(char) ? fontPx : fontPx * 0.55;
  }
  return width;
}

export function measureTextWidth(text: string, font = DEFAULT_FONT): number {
  const ctx = context2d();
  const size = Number(/(\d+(?:\.\d+)?)px/.exec(font)?.[1] ?? 12);
  if (!ctx) return fallbackMeasure(text, size);
  ctx.font = font;
  return ctx.measureText(text).width || fallbackMeasure(text, size);
}

/** 纯函数版本，便于单测注入测量器。 */
export function fitWidthWith(
  text: string,
  measure: (text: string) => number,
  options: FitWidthOptions = {},
): number {
  const maxCh = options.maxCh ?? 6;
  const minCh = options.minCh ?? 2;
  const zero = Math.max(1, measure('0'));
  const min = options.minPx ?? zero * minCh;
  const extra = options.extra ?? 0;
  const max = (options.maxPx ?? zero * maxCh) + extra;
  const width = measure(text) + extra;
  if (!Number.isFinite(width)) return max;
  return Math.max(min, Math.min(max, width));
}

export function useFitWidth(text: string, options: FitWidthOptions = {}): number {
  const { maxCh, minCh, extra, maxPx, minPx, font } = options;
  return useMemo(() => {
    const measure = (value: string) => measureTextWidth(value, font ?? DEFAULT_FONT);
    return fitWidthWith(text, measure, { maxCh, minCh, extra, maxPx, minPx });
  }, [text, maxCh, minCh, extra, maxPx, minPx, font]);
}
