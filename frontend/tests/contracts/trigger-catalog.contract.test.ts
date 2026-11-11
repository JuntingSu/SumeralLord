import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CATALOG } from '../../src/editor/legacy/catalog';

const fixturePath = fileURLToPath(new URL('../fixtures/trigger-catalog.json', import.meta.url));
const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8')) as typeof CATALOG;

function normalize(defs: typeof CATALOG.condition) {
  return defs.map((d) => ({
    op: d.op,
    kind: d.kind,
    label: d.label,
    text: d.text,
    group: d.group === true ? true : undefined,
    single: d.single === true ? true : undefined,
    params: (d.params || []).map((p) => ({
      key: p.key,
      type: p.type,
      label: p.label,
      def: p.def,
      any: p.any || undefined,
      unchanged: p.unchanged || undefined,
      auto: p.auto || undefined,
      flipped: p.flipped || undefined,
      patch: p.patch || undefined,
      spawn: p.spawn || undefined,
      min: p.min,
      max: p.max,
      maxLen: p.maxLen,
      values: p.values,
      placeholder: p.placeholder,
    })),
  }));
}

describe('触发器目录契约', () => {
  it('条件 op 与参数结构完全固定', () => {
    expect(normalize(CATALOG.condition)).toEqual(fixture.condition);
  });

  it('效果 op 与参数结构完全固定', () => {
    expect(normalize(CATALOG.effect)).toEqual(fixture.effect);
  });

  it('fixture 覆盖当前全部 op，且没有多余 op', () => {
    expect(fixture.condition.map((d) => d.op).sort()).toEqual(
      CATALOG.condition.map((d) => d.op).sort(),
    );
    expect(fixture.effect.map((d) => d.op).sort()).toEqual(
      CATALOG.effect.map((d) => d.op).sort(),
    );
    expect(fixture.condition).toHaveLength(11);
    expect(fixture.effect).toHaveLength(20);
  });

  it('每个 op 的参数 key 无重复', () => {
    for (const def of [...CATALOG.condition, ...CATALOG.effect]) {
      const keys = (def.params || []).map((p) => p.key);
      expect(new Set(keys).size, `${def.op} 参数 key 重复`).toBe(keys.length);
    }
  });
});
