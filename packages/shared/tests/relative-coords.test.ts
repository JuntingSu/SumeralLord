// 轴向偏移 ↔ 绝对地块：odd-r 正向换算、逆向最小偏移、越界与滚筒语义。
import { describe, it, expect } from 'vitest';
import { offsetFromTile, tileFromOffset, isTileIndex } from '../src/game/relative.js';
import { neighborsOf } from '../src/game/coord.js';

const geo = { rows: 4, columns: 5, cylindrical: false };
const cyc = { rows: 4, columns: 5, cylindrical: true };

describe('正向：anchor + (q, r) → 绝对地块', () => {
  it('零偏移落回锚点', () => {
    for (const anchor of [0, 7, 12, 19]) {
      expect(tileFromOffset(anchor, { q: 0, r: 0 }, geo)).toBe(anchor);
    }
  });

  it('同行偏移与行偏移符合 odd-r', () => {
    // anchor 0 = (row0, col0)
    expect(tileFromOffset(0, { q: 1, r: 0 }, geo)).toBe(1);
    expect(tileFromOffset(0, { q: 1, r: 1 }, geo)).toBe(6); // row1 col1（奇数行不动）
    // anchor 7 = (row1, col2)，anchorQ = 2
    expect(tileFromOffset(7, { q: -1, r: 0 }, geo)).toBe(6);
    expect(tileFromOffset(7, { q: 0, r: -1 }, geo)).toBe(2); // row0：col = 2 - 0 = 2
  });

  it('与邻接表一致：六个邻居都能由单位偏移得到', () => {
    const expected = new Set(neighborsOf(12, geo));
    const offsets = [
      { q: 1, r: 0 },
      { q: -1, r: 0 },
      { q: 0, r: 1 },
      { q: 0, r: -1 },
      { q: 1, r: -1 },
      { q: -1, r: 1 },
    ];
    const actual = new Set(
      offsets.map((offset) => tileFromOffset(12, offset, geo)).filter((tile): tile is number => tile !== null),
    );
    expect(actual).toEqual(expected);
  });

  it('行越界返回空值', () => {
    expect(tileFromOffset(0, { q: 0, r: -1 }, geo)).toBeNull();
    expect(tileFromOffset(19, { q: 0, r: 1 }, geo)).toBeNull();
  });

  it('非滚筒地图列越界返回空值', () => {
    expect(tileFromOffset(0, { q: -1, r: 0 }, geo)).toBeNull();
    expect(tileFromOffset(4, { q: 1, r: 0 }, geo)).toBeNull();
  });

  it('滚筒地图列越界按列 wrap', () => {
    expect(tileFromOffset(0, { q: -1, r: 0 }, cyc)).toBe(4);
    expect(tileFromOffset(4, { q: 1, r: 0 }, cyc)).toBe(0);
    expect(tileFromOffset(10, { q: -1, r: 0 }, cyc)).toBe(14); // (row2,col0) → (row2,col4)
  });

  it('非法锚点/非整数偏移返回空值', () => {
    expect(tileFromOffset(-1, { q: 0, r: 0 }, geo)).toBeNull();
    expect(tileFromOffset(20, { q: 0, r: 0 }, geo)).toBeNull();
    expect(tileFromOffset(0, { q: 0.5, r: 0 }, geo)).toBeNull();
    expect(tileFromOffset(0, { q: 0, r: 0 }, { rows: 0, columns: 0, cylindrical: false })).toBeNull();
  });
});

describe('逆向：两地块 → 最小偏移', () => {
  it('零距离偏移为 (0,0)', () => {
    for (const tile of [0, 3, 11, 19]) {
      expect(offsetFromTile(tile, tile, geo)).toEqual({ q: 0, r: 0 });
    }
  });

  it('任意两地块正逆往返一致（非滚筒）', () => {
    for (let anchor = 0; anchor < geo.rows * geo.columns; anchor += 1) {
      for (let tile = 0; tile < geo.rows * geo.columns; tile += 1) {
        const offset = offsetFromTile(anchor, tile, geo);
        expect(offset).not.toBeNull();
        expect(tileFromOffset(anchor, offset!, geo)).toBe(tile);
      }
    }
  });

  it('任意两地块正逆往返一致（滚筒，取最小 q）', () => {
    for (let anchor = 0; anchor < cyc.rows * cyc.columns; anchor += 1) {
      for (let tile = 0; tile < cyc.rows * cyc.columns; tile += 1) {
        const offset = offsetFromTile(anchor, tile, cyc);
        expect(offset).not.toBeNull();
        expect(tileFromOffset(anchor, offset!, cyc)).toBe(tile);
      }
    }
  });

  it('滚筒地图首尾列取行内最小偏移', () => {
    expect(offsetFromTile(0, 4, cyc)).toEqual({ q: -1, r: 0 });
    expect(offsetFromTile(4, 0, cyc)).toEqual({ q: 1, r: 0 });
  });

  it('越界索引返回空值', () => {
    expect(offsetFromTile(-1, 0, geo)).toBeNull();
    expect(offsetFromTile(0, 20, geo)).toBeNull();
  });
});

describe('isTileIndex', () => {
  it('整型范围内才算合法地块', () => {
    expect(isTileIndex(0, geo)).toBe(true);
    expect(isTileIndex(19, geo)).toBe(true);
    expect(isTileIndex(20, geo)).toBe(false);
    expect(isTileIndex(1.5, geo)).toBe(false);
  });
});
