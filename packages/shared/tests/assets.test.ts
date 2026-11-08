import { describe, expect, it } from 'vitest';
import {
  ASSET_SCHEMA_VERSION,
  REACH_RADIUS_MAX,
  STANDARD_REACH_OFFSETS,
  TERRAIN_RULE_SCHEMA_VERSION,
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
  type TerrainRule,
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
    rule_schema_version: TERRAIN_RULE_SCHEMA_VERSION,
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

  it('接受合法的 v1 规则，拒绝旧版本与非法规则', () => {
    const rule: TerrainRule = {
      id: 'r1',
      when: { op: 'soldier_enter' },
      effects: [
        {
          op: 'update_soldier',
          tiles: [{ q: 0, r: 0 }],
          patch: { strength: 2, owner: 'unchanged', movement: 'unchanged' },
        },
      ],
    };
    expect(validateTerrainLogic(validLogic({ rules: [rule] }))).toBeNull();
    expect(validateTerrainLogic(validLogic({ rules: [{} as never] }))).not.toBeNull();
    expect(validateTerrainLogic(validLogic({ rule_schema_version: 0 as never }))).not.toBeNull();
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

describe('validateTerrainDraft', () => {
  it('组合校验名称/tag/逻辑', () => {
    expect(validateTerrainDraft({ name: '沼泽', tags: ['地形'], logic: validLogic() })).toBeNull();
    expect(validateTerrainDraft({ name: '', tags: [], logic: validLogic() })).not.toBeNull();
    expect(validateTerrainDraft({ name: '沼泽', tags: ['a', 'a'], logic: validLogic() })).not.toBeNull();
    expect(validateTerrainDraft({ name: '沼泽', tags: [], logic: { ...validLogic(), rules: [{} as never] } })).not.toBeNull();
  });
});

describe('normalizeTerrainLogic（旧 schema 兼容）', () => {
  it('schema 1 的 enter.from 数组 → 单值，contact 布尔 → any/null，like 缺失 → null', () => {
    const normalized = normalizeTerrainLogic({
      schema_version: 1,
      connectivity: 'NORMAL',
      is_stronghold: false,
      counter: 1,
      inactivity: { enter: { from: ['ocean'] }, contact: false },
      reach_in: [{ dq: 1, dr: 0 }],
      reach_out: [{ dq: 1, dr: 0 }],
      style: { color: '#4a5d3a', transparent: false },
      rule_schema_version: 0,
      rules: [],
    });
    expect(normalized).not.toBeNull();
    expect(normalized!.schema_version).toBe(ASSET_SCHEMA_VERSION);
    expect(normalized!.inactivity.enter).toBe('ocean');
    expect(normalized!.inactivity.contact).toBeNull();
    expect(normalized!.like).toBeNull();
    expect(normalized!.reach_in).toEqual([{ dq: 1, dr: 0 }]);
    expect(normalized!.rule_schema_version).toBe(TERRAIN_RULE_SCHEMA_VERSION);
    expect(normalized!.rules).toEqual([]);
  });

  it('旧 contact=true → any；enter=any 数组 → any；空数组 → null', () => {
    const trueContact = normalizeTerrainLogic({
      schema_version: 1,
      inactivity: { enter: { from: ['any'] }, contact: true },
    });
    expect(trueContact!.inactivity.enter).toBe('any');
    expect(trueContact!.inactivity.contact).toBe('any');

    const emptyEnter = normalizeTerrainLogic({
      schema_version: 1,
      inactivity: { enter: { from: [] }, contact: false },
    });
    expect(emptyEnter!.inactivity.enter).toBeNull();
  });

  it('like 兼容单值与旧数组：数组取第一个基础地形', () => {
    expect(normalizeTerrainLogic({ schema_version: 1, like: 'ocean' })!.like).toBe('ocean');
    expect(normalizeTerrainLogic({ schema_version: 1, like: ['plain', 'ocean'] })!.like).toBe('plain');
    expect(normalizeTerrainLogic({ schema_version: 1, like: ['any'] })!.like).toBeNull();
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
