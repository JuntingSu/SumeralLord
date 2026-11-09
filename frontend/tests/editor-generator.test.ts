import { describe, expect, it } from 'vitest';
import { validateMapData } from '@dl/shared';
import { generate } from '../src/editor/core/generator';

function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

describe('随机地图生成器', () => {
  it.each(['plain', 'random', 'river', 'pvp'] as const)('mode=%s 产出合法地图', (mode) => {
    const map = generate({ row: 9, column: 11, playerNum: 2, mode }, seeded(42));
    expect(map.battlefield).toHaveLength(99);
    expect(map.player_num).toBe(2);
    expect(validateMapData(map)).toBe(true);
  });

  it('同一随机序列产出一致（可与旧实现做对拍）', () => {
    const a = generate({ row: 9, column: 11, playerNum: 2, mode: 'river' }, seeded(7));
    const b = generate({ row: 9, column: 11, playerNum: 2, mode: 'river' }, seeded(7));
    expect(a.battlefield).toEqual(b.battlefield);
  });
});
