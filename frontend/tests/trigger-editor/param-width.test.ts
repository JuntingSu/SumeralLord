// 参数 chip 宽度：chrome 计入上下限、select 额外留箭头、CJK、最大值覆盖。
import { describe, expect, it } from 'vitest';
import {
  CHIP_CHROME,
  INPUT_CHROME,
  SELECT_CHROME,
  fitWidthWith,
} from '../../src/editor/trigger/editor/ui/use-fit-width';

const measure = (text: string): number => text.length * 10;

describe('fitWidthWith', () => {
  it('未超上限时按内容收缩', () => {
    expect(fitWidthWith('abc', measure)).toBe(30);
  });

  it('超过上限固定在上限', () => {
    expect(fitWidthWith('abcdefghij', measure)).toBe(60);
  });

  it('低于下限时保底', () => {
    expect(fitWidthWith('a', measure)).toBe(20);
  });

  it('chrome 同时计入内容宽与上下限', () => {
    // 下限 2ch + chrome，上限 6ch + chrome
    expect(fitWidthWith('a', measure, { chrome: 18 })).toBe(38);
    expect(fitWidthWith('abcdefghij', measure, { chrome: 18 })).toBe(78);
    // 未触到上下限时：内容宽 + chrome
    expect(fitWidthWith('abc', measure, { chrome: 18 })).toBe(48);
  });

  it('path 覆盖最大宽度（maxPx 已是总宽）', () => {
    expect(fitWidthWith('a'.repeat(50), measure, { maxPx: 420 })).toBe(420);
  });

  it('CJK 按字符宽度测量（注入测量器）', () => {
    const cjk = (text: string): number => [...text].length * 12;
    expect(fitWidthWith('地块', cjk, { maxCh: 6 })).toBe(24);
    expect(fitWidthWith('地块归属变化测试', cjk, { maxCh: 6 })).toBe(72);
  });

  it('select 的 chrome 必须容得下原生箭头，否则标签会被浏览器加省略号', () => {
    // Chromium 会把箭头画在内容框内（12.5px 字体实测约 21px），内边距 21 + 边框 2 之外还要留箭头。
    const paddingAndBorder = 21 + 2;
    expect(SELECT_CHROME).toBeGreaterThan(paddingAndBorder + 21);

    const label = 'P1 红方';
    const width = fitWidthWith(label, measure, { minCh: 4, maxCh: 19, chrome: SELECT_CHROME });
    // 文本 + 内边距 + 边框 + 箭头，全部放得下
    expect(width).toBeGreaterThanOrEqual(measure(label) + paddingAndBorder + 21);
  });

  it('输入框与 chip 的 chrome 覆盖内边距与边框', () => {
    expect(INPUT_CHROME).toBeGreaterThanOrEqual(6 + 6 + 1 + 1);
    expect(CHIP_CHROME).toBeGreaterThanOrEqual(6 + 6);
  });
});
