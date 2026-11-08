import { describe, expect, it } from 'vitest';
import { validateMapData } from '@dl/shared';
import {
  addPlayer,
  createDefaultMap,
  movePlayerSeat,
  removePlayer,
  resizeMap,
  serialize,
} from '../src/editor/core/map';

describe('编辑器地图操作', () => {
  it('新建默认图通过 shared 校验', () => {
    const map = createDefaultMap(7, 10, 2);
    expect(map.battlefield).toHaveLength(70);
    expect(map.player_num).toBe(2);
    expect(validateMapData(map)).toBe(true);
  });

  it('四边扩缩保持扁平数组长度与左下原点', () => {
    const map = createDefaultMap(7, 10, 2);
    resizeMap(map, { top: 1, bottom: 1, left: 1, right: 1 });
    expect([map.row, map.column]).toEqual([9, 12]);
    expect(map.battlefield).toHaveLength(108);
    resizeMap(map, { top: -1, bottom: -1, left: -1, right: -1 });
    expect([map.row, map.column]).toEqual([7, 10]);
    expect(validateMapData(map)).toBe(true);
  });

  it('删除势力级联清理归属并压缩 seat', () => {
    const map = createDefaultMap(6, 6, 3);
    map.battlefield[1] = [0, 3, 5];
    removePlayer(map, 2);
    expect(map.player_num).toBe(2);
    expect(map.battlefield[1][1]).toBe(2);
    expect(map.player_list.map((p) => p.seat)).toEqual([1, 2]);
  });

  it('新增势力分配最小空座', () => {
    const map = createDefaultMap(2, 2, 2);
    const p = addPlayer(map);
    expect(p.seat).toBe(3);
    expect(p.flag).toBe(3);
    expect(map.player_num).toBe(3);
  });

  it('调整座次同步战场归属', () => {
    const map = createDefaultMap(3, 3, 3);
    map.battlefield[0] = [0, 1, 5];
    map.battlefield[1] = [0, 2, 5];
    movePlayerSeat(map, 1, 3);
    expect(map.player_list.find((p) => p.name === '玩家1')?.seat).toBe(3);
    expect(map.battlefield[0][1]).toBe(3);
    expect(map.battlefield[1][1]).toBe(1);
  });

  it('序列化剔除 id', () => {
    const map = createDefaultMap(2, 2, 1);
    (map as unknown as { id: string }).id = 'x';
    expect('id' in serialize(map)).toBe(false);
  });
});
