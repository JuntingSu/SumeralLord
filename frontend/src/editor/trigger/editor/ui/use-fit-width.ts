// 参数 chip 宽度：canvas 测宽 + 控件自身 chrome，超上限省略号。
//
// 宽度 = 文本宽 + chrome（内边距 + 边框 + 原生下拉箭头），下限/上限同样是"含 chrome 的总宽"。
// 早先的做法是给一个猜出来的 extra，且 select 只算了内边距、没算 Chromium 画在内容框里的
// 下拉箭头，于是任何枚举值都会被 Chrome 追加省略号（"P1 红方" → "P1 …"）。字体也必须与
// editor.css 里 `.tge-param` 控件的字号一致（12.5px），否则测量值本身偏窄。
import { useMemo } from 'react';

export const DEFAULT_FONT = '12.5px "Microsoft YaHei", "PingFang SC", "Segoe UI", sans-serif';

/** 输入框：两侧 6px padding + 1px 边框，再留 2px 余量（各上下文里最大的一份）。 */
export const INPUT_CHROME = 16;
/** 下拉：内边距 21（5 + 16）+ 边框 2 + 原生箭头 21 + 余量 2。 */
export const SELECT_CHROME = 46;
/** 值组件 chip：两侧 6px padding，无边框，再留 2px 余量。 */
export const CHIP_CHROME = 14;

export interface FitWidthOptions {
  /** 上限 ch，默认 6（含 chrome 的总宽上限 = chrome + 1ch × maxCh） */
  maxCh?: number;
  /** 下限 ch，默认 2 */
  minCh?: number;
  /**
   * 文字以外的固定像素：内边距 + 边框（+ select 原生箭头），用上面的常量。
   * 默认 0，即直接按文字宽。
   */
  chrome?: number;
  /** 直接给最大像素（已是含 chrome 的总宽，path/list 覆盖） */
  maxPx?: number;
  /** 直接给最小像素（已是含 chrome 的总宽） */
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
  const size = Number(/(\d+(?:\.\d+)?)px/.exec(font)?.[1] ?? 12.5);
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
  const chrome = options.chrome ?? 0;
  const min = options.minPx ?? chrome + zero * minCh;
  const max = options.maxPx ?? chrome + zero * maxCh;
  const width = measure(text) + chrome;
  if (!Number.isFinite(width)) return max;
  return Math.max(min, Math.min(max, width));
}

export function useFitWidth(text: string, options: FitWidthOptions = {}): number {
  const { maxCh, minCh, chrome, maxPx, minPx, font } = options;
  return useMemo(() => {
    const measure = (value: string) => measureTextWidth(value, font ?? DEFAULT_FONT);
    return fitWidthWith(text, measure, { maxCh, minCh, chrome, maxPx, minPx });
  }, [text, maxCh, minCh, chrome, maxPx, minPx, font]);
}
