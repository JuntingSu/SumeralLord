import { describe, expect, it } from 'vitest';
import { EFFECT_PARAM_SPECS } from '@dl/shared';
import { CATALOG } from '../src/editor/legacy/catalog';

describe('legacy 触发器目录契约', () => {
  it('条件 op 列表保持旧版', () => {
    expect(CATALOG.condition.map((d) => d.op)).toEqual([
      'and',
      'or',
      'not',
      'if',
      'tile_owner_changed',
      'force_gone',
      'state_assert',
      'phase_start',
      'phase_end',
      'turn_start',
      'trigger_fired',
    ]);
  });

  it('效果 op 与 shared EFFECT_PARAM_SPECS 完全覆盖', () => {
    const legacy = CATALOG.effect.map((d) => d.op).sort();
    const shared = Object.keys(EFFECT_PARAM_SPECS).sort();
    expect(legacy).toEqual(shared);
    expect(legacy).toHaveLength(20);
  });

  it('目录项保留 kind 与参数声明', () => {
    for (const def of CATALOG.condition) expect(def.kind).toBe('condition');
    for (const def of CATALOG.effect) expect(def.kind).toBe('effect');
    const spawn = CATALOG.effect.find((d) => d.op === 'spawn_soldier');
    expect(spawn?.params?.map((p) => p.key)).toEqual(['tile', 'force', 'strength', 'movement']);
    expect(spawn?.params?.find((p) => p.key === 'movement')?.def).toBe('false');
  });
});
