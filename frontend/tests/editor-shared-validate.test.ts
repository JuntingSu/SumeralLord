import { describe, expect, it } from 'vitest';
import { validateMapData } from '@dl/shared';
import { createDefaultMap } from '../src/editor/core/map';
import { blockingIssues, collectMapIssues, isMapLegal } from '../src/editor/core/validate';

describe('编辑器硬校验以 shared 为准', () => {
  it('合法地图：shared 通过，blocking 为空', () => {
    const map = createDefaultMap(5, 5, 2);
    expect(validateMapData(map)).toBe(true);
    expect(isMapLegal(map)).toBe(true);
    expect(blockingIssues(map)).toEqual([]);
  });

  it('结构非法：shared 拒绝，blocking 返回本地详细错误', () => {
    const map = createDefaultMap(3, 3, 2) as unknown as { battlefield: Array<[number, number, number]> };
    map.battlefield[0] = [2, 128, 0];
    expect(validateMapData(map)).toBe(false);
    const errors = blockingIssues(map);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.some((e) => e.text.includes('地形值 2 非法'))).toBe(true);
  });

  it('shared 拒绝但本地未覆盖：返回通用 shared 错误', () => {
    const map = createDefaultMap(3, 3, 2) as unknown as Record<string, unknown>;
    map.trigger_schema_version = 2;
    map.triggers = [
      {
        id: 't1',
        when: { op: 'turn_start', turn: 'any' },
        effects: [{ op: 'not_a_real_effect' }],
      },
    ];
    // 本地逐条校验只做结构检查，不认识 unknown op
    const localErrors = collectMapIssues(map).filter((i) => i.level === 'error');
    expect(localErrors).toEqual([]);
    expect(validateMapData(map)).toBe(false);
    const errors = blockingIssues(map);
    expect(errors).toHaveLength(1);
    expect(errors[0].text).toContain('shared validateMapData');
  });

  it('shared 接受但本地更严格：blocking 放行', () => {
    const map = createDefaultMap(3, 3, 2);
    map.player_list[0].team = 1.5;
    // 本地要求 team 为整数
    expect(collectMapIssues(map).some((i) => i.level === 'error')).toBe(true);
    // shared 只要求 number，合法
    expect(validateMapData(map)).toBe(true);
    expect(blockingIssues(map)).toEqual([]);
    expect(isMapLegal(map)).toBe(true);
  });
});
