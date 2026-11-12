// 文本变量插入：按光标/选区替换，返回新文本与插入后的光标位置。
export function insertTokenAt(
  value: string,
  start: number,
  end: number,
  token: string,
): { text: string; cursor: number } {
  const from = Math.max(0, Math.min(start, value.length));
  const to = Math.max(from, Math.min(end, value.length));
  const text = `${value.slice(0, from)}${token}${value.slice(to)}`;
  return { text, cursor: from + token.length };
}
