// 文本变量插入：光标位置、选区替换、光标落点。
import { describe, expect, it } from 'vitest';
import { insertTokenAt } from '../src/editor/trigger/registry/text-token';

describe('文本变量插入', () => {
  it('在光标处插入并移动光标', () => {
    expect(insertTokenAt('abc', 1, 1, '{x}')).toEqual({ text: 'a{x}bc', cursor: 4 });
  });

  it('替换选区', () => {
    expect(insertTokenAt('abcd', 1, 3, '{x}')).toEqual({ text: 'a{x}d', cursor: 4 });
  });

  it('越界位置夹到文本范围', () => {
    expect(insertTokenAt('ab', 99, 99, '{x}')).toEqual({ text: 'ab{x}', cursor: 5 });
    expect(insertTokenAt('ab', -3, -1, '{x}')).toEqual({ text: '{x}ab', cursor: 3 });
  });
});
