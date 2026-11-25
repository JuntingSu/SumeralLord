import { describe, expect, it } from 'vitest';
import {
  ASSET_SCHEMA_VERSION,
  REACH_RADIUS_MAX,
  STANDARD_REACH_OFFSETS,
  TERRAIN_RULES_V4_VERSION,
  isOffsetWithinRadius,
  matchesInactivityFrom,
  normalizeTerrainLogic,
  sortReachOffsets,
  standardReachOffsets,
  toggleReachOffset,
  validateAssetName,
  validateAssetTags,
  validateTerrainDraft,
  validateTerrainLogic,
  type TerrainLogic,
  type TriggerDefV4,
} from '../src/index.js';

function validLogic(overrides: Partial<TerrainLogic> = {}): TerrainLogic {
  return {
    schema_version: ASSET_SCHEMA_VERSION,
    connectivity: 'NORMAL',
    is_stronghold: false,
    counter: 1,
    inactivity: { enter: 'ocean', contact: null },
    like: null,
    reach_in: standardReachOffsets(),
    reach_out: standardReachOffsets(),
    style: { color: '#4a5d3a', transparent: false },
    rule_schema_version: TERRAIN_RULES_V4_VERSION,
    rules: [],
    ...overrides,
  };
}

describe('validateTerrainLogic', () => {
  it('接受合法地形逻辑', () => {
    expect(validateTerrainLogic(validLogic())).toBeNull();
  });

  it('接受空邻居列表（不可进入/不可离开）', () => {
    expect(validateTerrainLogic(validLogic({ reach_in: [], reach_out: [] }))).toBeNull();
  });

  it('接受失活/等同的合法单值', () => {
    expect(
      validateTerrainLogic(
        validLogic({
          inactivity: { enter: 'plain', contact: 'any' },
          like: 'ocean',
        }),
      ),
    ).toBeNull();
    expect(validateTerrainLogic(validLogic({ inactivity: { enter: null, contact: null }, like: null }))).toBeNull();
  });

  it('拒绝错误的 schema_version', () => {
    expect(validateTerrainLogic(validLogic({ schema_version: 1 as never }))).not.toBeNull();
  });

  it('拒绝非法连通性', () => {
    expect(validateTerrainLogic(validLogic({ connectivity: 'BROKEN' as never }))).not.toBeNull();
  });

  it('拒绝全断地形设为据点或带反击次数', () => {
    expect(validateTerrainLogic(validLogic({ connectivity: 'FULL_BREAK', is_stronghold: true, counter: 0 }))).not.toBeNull();
    expect(validateTerrainLogic(validLogic({ connectivity: 'FULL_BREAK', counter: 1 }))).not.toBeNull();
    expect(validateTerrainLogic(validLogic({ connectivity: 'FULL_BREAK', counter: 0 }))).toBeNull();
  });

  it('拒绝越界反击次数', () => {
    expect(validateTerrainLogic(validLogic({ counter: -1 }))).not.toBeNull();
    expect(validateTerrainLogic(validLogic({ counter: 1.5 }))).not.toBeNull();
    expect(validateTerrainLogic(validLogic({ counter: 1_000_000_001 }))).not.toBeNull();
  });

  it('拒绝失活的非法取值：未知地形、数组、旧布尔值', () => {
    expect(validateTerrainLogic(validLogic({ inactivity: { enter: 'swamp' as never, contact: null } }))).not.toBeNull();
    expect(validateTerrainLogic(validLogic({ inactivity: { enter: ['ocean'] as never, contact: null } }))).not.toBeNull();
    expect(validateTerrainLogic(validLogic({ inactivity: { enter: null, contact: true as never } }))).not.toBeNull();
    expect(
      validateTerrainLogic(validLogic({ inactivity: { enter: 'ocean', contact: 'city' } })),
    ).toBeNull();
  });

  it('like 只接受五个基础地形或 null', () => {
    expect(validateTerrainLogic(validLogic({ like: 'mountain' }))).toBeNull();
    expect(validateTerrainLogic(validLogic({ like: 'any' as never }))).not.toBeNull();
    expect(validateTerrainLogic(validLogic({ like: ['ocean'] as never }))).not.toBeNull();
    expect(validateTerrainLogic(validLogic({ like: 'swamp' as never }))).not.toBeNull();
  });

  it('拒绝非法邻居偏移', () => {
    expect(validateTerrainLogic(validLogic({ reach_in: '六邻' as never }))).not.toBeNull();
    expect(validateTerrainLogic(validLogic({ reach_in: [{ dq: 0.5, dr: 0 }] }))).not.toBeNull();
    expect(validateTerrainLogic(validLogic({ reach_in: [{ dq: 0, dr: 0 }] }))).not.toBeNull();
    expect(validateTerrainLogic(validLogic({ reach_in: [{ dq: REACH_RADIUS_MAX + 1, dr: 0 }] }))).not.toBeNull();
    expect(
      validateTerrainLogic(validLogic({ reach_in: [{ dq: 1, dr: 0 }, { dq: 1, dr: 0 }] })),
    ).not.toBeNull();
  });

  it('拒绝非法样式', () => {
    expect(validateTerrainLogic(validLogic({ style: { color: 'red', transparent: false } }))).not.toBeNull();
    expect(validateTerrainLogic(validLogic({ style: { color: '#fff', transparent: false } }))).not.toBeNull();
    expect(
      validateTerrainLogic(validLogic({ style: { color: '#aabbcc', transparent: 'no' as never } })),
    ).not.toBeNull();
  });

  it('接受合法的 v4 规则，拒绝旧版本与非法规则', () => {
    const rule: TriggerDefV4 = {
      id: 'r1',
      when: {
        op: 'soldier_enter',
        params: { tile: selfOffset(0, 0) },
      },
      effects: [
        {
          op: 'update_soldier',
          params: {
            tile: selfOffset(0, 0),
            patch: {
              kind: 'patch',
              fields: {
                strength: { kind: 'literal', type: 'int', value: 2 },
                owner: { kind: 'modifier', modifier: 'unchanged' },
                movement: { kind: 'modifier', modifier: 'unchanged' },
              },
            },
          },
        },
      ],
    };
    expect(validateTerrainLogic(validLogic({ rules: [rule] }))).toBeNull();
    expect(validateTerrainLogic(validLogic({ rules: [{ id: 'x' } as never] }))).not.toBeNull();
    expect(validateTerrainLogic(validLogic({ rule_schema_version: 1 as never }))).not.toBeNull();
    expect(validateTerrainLogic(validLogic({ rules: [rule, rule] }))).not.toBeNull();
  });

  it('v4 规则拒绝未知 op、宏与重复 id', () => {
    const base = {
      id: 'r1',
      when: { op: 'turn_start', params: { turn: { kind: 'literal' as const, type: 'int' as const, value: 1 } } },
      effects: [{ op: 'spawn_soldier', params: { tile: { kind: 'literal' as const, value: 3 }, force: { kind: 'literal' as const, value: 1 } } }],
    };
    expect(validateTerrainLogic(validLogic({ rules: [{ ...base, id: 'a', when: { op: 'nope', params: {} } } as never] }))).not.toBeNull();
    expect(
      validateTerrainLogic(
        validLogic({
          rules: [{ ...base, id: 'm', when: { kind: 'macro', macroId: 'x', version: 1, params: {} } } as never],
        }),
      ),
    ).not.toBeNull();
    expect(validateTerrainLogic(validLogic({ rules: [{ ...base, id: 'dup' }, { ...base, id: 'dup' }] }))).not.toBeNull();
  });
});

describe('validateAssetName / validateAssetTags', () => {
  it('校验名称', () => {
    expect(validateAssetName('沼泽')).toBeNull();
    expect(validateAssetName('')).not.toBeNull();
    expect(validateAssetName('   ')).not.toBeNull();
    expect(validateAssetName('a'.repeat(33))).not.toBeNull();
    expect(validateAssetName('a\nb')).not.toBeNull();
  });

  it('校验 tag', () => {
    expect(validateAssetTags([])).toBeNull();
    expect(validateAssetTags(['地形', 'PVE'])).toBeNull();
    expect(validateAssetTags(['a', 'a'])).not.toBeNull();
    expect(validateAssetTags(['a'.repeat(17)])).not.toBeNull();
    expect(validateAssetTags(['1', '2', '3', '4', '5', '6'])).not.toBeNull();
    expect(validateAssetTags('tag' as never)).not.toBeNull();
  });
});

const selfOffset = (q: number, r: number) => ({
  kind: 'value' as const,
  node: {
    op: 'relative_tile',
    params: {
      anchor: { kind: 'value' as const, node: { op: 'self_tile', params: {} } },
      // 省略 type：规范化会按参数选中类型回落，避免往返差异。
      dqr: { kind: 'literal' as const, value: { q, r } },
    },
  },
});

describe('validateTerrainDraft', () => {
  it('组合校验名称/tag/逻辑', () => {
    expect(validateTerrainDraft({ name: '沼泽', tags: ['地形'], logic: validLogic() })).toBeNull();
    expect(validateTerrainDraft({ name: '', tags: [], logic: validLogic() })).not.toBeNull();
    expect(validateTerrainDraft({ name: '沼泽', tags: ['a', 'a'], logic: validLogic() })).not.toBeNull();
    expect(validateTerrainDraft({ name: '沼泽', tags: [], logic: { ...validLogic(), rules: [{} as never] } })).not.toBeNull();
  });
});

describe('normalizeTerrainLogic（v4）', () => {
  it('保留并规范化 v4 规则', () => {
    const rule: TriggerDefV4 = {
      id: 'r1',
      when: {
        op: 'soldier_enter',
        params: { tile: selfOffset(1, 0) },
      },
      effects: [
        {
          op: 'spawn_soldier',
          params: {
            tile: selfOffset(0, 0),
            force: { kind: 'literal', value: 1 },
            strength: { kind: 'literal', value: 1 },
            movement: { kind: 'literal', value: false },
          },
        },
      ],
    };
    const normalized = normalizeTerrainLogic(validLogic({ rules: [rule] }));
    expect(normalized).not.toBeNull();
    expect(normalized!.schema_version).toBe(ASSET_SCHEMA_VERSION);
    expect(normalized!.rule_schema_version).toBe(TERRAIN_RULES_V4_VERSION);
    expect(normalized!.rules).toHaveLength(1);
    expect(normalized!.rules[0].id).toBe('r1');
    expect(normalized!.rules[0].when).toEqual({
      op: 'soldier_enter',
      params: { tile: selfOffset(1, 0) },
    });
    // 规范化必须幂等（round-trip 稳定）
    expect(normalizeTerrainLogic(normalized)!.rules).toEqual(normalized!.rules);
  });

  it('旧规则版本（v0/v1）返回 null', () => {
    expect(normalizeTerrainLogic({ schema_version: 1, rule_schema_version: 1, rules: [] })).toBeNull();
    expect(normalizeTerrainLogic({ schema_version: 1, rule_schema_version: 0, rules: [] })).toBeNull();
    expect(normalizeTerrainLogic({ schema_version: 1 })).toBeNull();
  });

  it('非法规则结构返回 null', () => {
    expect(
      normalizeTerrainLogic(validLogic({ rules: [{ id: 'x', when: { op: 'turn_start' } } as never] })),
    ).toBeNull();
  });

  it('非法输入返回 null', () => {
    expect(normalizeTerrainLogic(null)).toBeNull();
    expect(normalizeTerrainLogic('x')).toBeNull();
  });
});

describe('matchesInactivityFrom（like 语义）', () => {
  it('required = null 不触发', () => {
    expect(matchesInactivityFrom(null, { builtin: 'ocean', like: null })).toBe(false);
  });

  it('required = any 任意出发地形都触发（出发 like=null 也算）', () => {
    expect(matchesInactivityFrom('any', { builtin: null, like: null })).toBe(true);
    expect(matchesInactivityFrom('any', { builtin: 'plain', like: null })).toBe(true);
  });

  it('内置地形按自身的实际地形命中', () => {
    expect(matchesInactivityFrom('ocean', { builtin: 'ocean', like: null })).toBe(true);
    expect(matchesInactivityFrom('ocean', { builtin: 'plain', like: null })).toBe(false);
  });

  it('自定义地形按 like 命中', () => {
    expect(matchesInactivityFrom('ocean', { builtin: null, like: 'ocean' })).toBe(true);
    expect(matchesInactivityFrom('ocean', { builtin: null, like: 'plain' })).toBe(false);
    expect(matchesInactivityFrom('ocean', { builtin: null, like: null })).toBe(false);
  });

  it('like 命中与 required 不同基础地形时不触发', () => {
    expect(matchesInactivityFrom('ocean', { builtin: null, like: 'mountain' })).toBe(false);
    expect(matchesInactivityFrom('plain', { builtin: null, like: 'plain' })).toBe(true);
  });

  it('到达格的 builtin / like 也参与命中', () => {
    expect(
      matchesInactivityFrom('ocean', { builtin: 'plain', like: null }, { builtin: null, like: 'ocean' }),
    ).toBe(true);
    expect(
      matchesInactivityFrom('plain', { builtin: null, like: null }, { builtin: 'plain', like: null }),
    ).toBe(true);
    expect(
      matchesInactivityFrom('mountain', { builtin: 'plain', like: null }, { builtin: 'ocean', like: 'plain' }),
    ).toBe(false);
  });
});

describe('轴向偏移工具', () => {
  it('标准六邻是独立副本', () => {
    const copy = standardReachOffsets();
    copy[0].dq = 99;
    expect(STANDARD_REACH_OFFSETS[0].dq).toBe(1);
  });

  it('半径判定使用 max(|dq|,|dr|,|dq+dr|)', () => {
    expect(isOffsetWithinRadius({ dq: 6, dr: 0 })).toBe(true);
    expect(isOffsetWithinRadius({ dq: 0, dr: 6 })).toBe(true);
    expect(isOffsetWithinRadius({ dq: 3, dr: 3 })).toBe(true);
    expect(isOffsetWithinRadius({ dq: 4, dr: 3 })).toBe(false);
  });

  it('排序是全序且稳定', () => {
    const sorted = sortReachOffsets([
      { dq: 0, dr: 1 },
      { dq: -1, dr: 1 },
      { dq: 0, dr: -1 },
      { dq: 1, dr: 0 },
    ]);
    expect(sorted).toEqual([
      { dq: -1, dr: 1 },
      { dq: 0, dr: -1 },
      { dq: 0, dr: 1 },
      { dq: 1, dr: 0 },
    ]);
  });

  it('双选时：不在任一列表 → 同时加入', () => {
    const result = toggleReachOffset({ reach_in: [], reach_out: [] }, { dq: 1, dr: 0 }, ['in', 'out']);
    expect(result.reach_in).toEqual([{ dq: 1, dr: 0 }]);
    expect(result.reach_out).toEqual([{ dq: 1, dr: 0 }]);
  });

  it('双选时：只在其中一个列表 → 补进另一个，不删除', () => {
    const result = toggleReachOffset({ reach_in: [{ dq: 1, dr: 0 }], reach_out: [] }, { dq: 1, dr: 0 }, [
      'in',
      'out',
    ]);
    expect(result.reach_in).toEqual([{ dq: 1, dr: 0 }]);
    expect(result.reach_out).toEqual([{ dq: 1, dr: 0 }]);
  });

  it('双选时：两个列表都有 → 同时移除', () => {
    const result = toggleReachOffset(
      { reach_in: [{ dq: 1, dr: 0 }], reach_out: [{ dq: 1, dr: 0 }] },
      { dq: 1, dr: 0 },
      ['in', 'out'],
    );
    expect(result.reach_in).toEqual([]);
    expect(result.reach_out).toEqual([]);
  });

  it('单选时只改选中的列表', () => {
    const result = toggleReachOffset(
      { reach_in: [{ dq: 1, dr: 0 }], reach_out: [{ dq: 1, dr: 0 }] },
      { dq: 1, dr: 0 },
      ['in'],
    );
    expect(result.reach_in).toEqual([]);
    expect(result.reach_out).toEqual([{ dq: 1, dr: 0 }]);
  });

  it('未选中任何按钮时原样返回', () => {
    const result = toggleReachOffset(
      { reach_in: [{ dq: 1, dr: 0 }], reach_out: [] },
      { dq: 2, dr: 0 },
      [],
    );
    expect(result.reach_in).toEqual([{ dq: 1, dr: 0 }]);
    expect(result.reach_out).toEqual([]);
  });
});
