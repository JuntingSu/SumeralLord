// 参数 chip 宽度：6ch 上限、select 额外宽度、CJK、最小值。
import { describe, expect, it } from 'vitest';
import { fitWidthWith } from '../../src/editor/trigger/editor/ui/use-fit-width';

const measure = (text: string): number => text.length * 10;

describe('fitWidthWith', () => {
  it('未超 6ch 时按内容收缩', () => {
    expect(fitWidthWith('abc', measure)).toBe(30);
  });

  it('超过 6ch 固定在上限', () => {
    expect(fitWidthWith('abcdefghij', measure)).toBe(60);
  });

  it('低于 2ch 时保底', () => {
    expect(fitWidthWith('a', measure)).toBe(20);
  });

  it('select 额外加箭头宽度', () => {
    expect(fitWidthWith('ab', measure, { extra: 18 })).toBe(38);
    expect(fitWidthWith('abcdefgh', measure, { extra: 18 })).toBe(78);
  });

  it('path 覆盖最大宽度', () => {
    expect(fitWidthWith('a'.repeat(50), measure, { maxPx: 420 })).toBe(420);
  });

  it('CJK 按字符宽度测量（注入测量器）', () => {
    const cjk = (text: string): number => [...text].length * 12;
    expect(fitWidthWith('地块', cjk, { maxCh: 6 })).toBe(24);
    expect(fitWidthWith('地块归属变化测试', cjk, { maxCh: 6 })).toBe(72);
  });
});
