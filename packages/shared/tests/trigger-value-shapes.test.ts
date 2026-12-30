// 值形态规则与具体类型无关：用运行时注入的新类型 at 验证，不依赖类型枚举。
// 声明 List<List<at>> 的参数：at / List<at> 报错，List<List<at>> 直填，List<List<List<at>>> 升格。
import { describe, expect, it } from 'vitest';
import type { EffectDef, ResolvedParams, TypeDef } from '../src/trigger/index.js';
import {
  NAMED_TYPES,
  forEachCombination,
  registerComponent,
  resolveParams,
  validateComponent,
  validateDocumentV4,
} from '../src/trigger/index.js';

// 运行时注入一个全新类型（仅本测试文件可见，vitest 按文件隔离）。
const AT: TypeDef = {
  id: 'at',
  label: '新类型',
  shape: 'primitive',
  supertypes: [],
  enumerable: true,
  ordered: false,
  runtimeType: 'string',
  widget: 'text',
  literalAllowed: true,
  requiresMap: false,
  default: '',
};
(NAMED_TYPES as unknown as Record<string, TypeDef>).at = AT;

const def: EffectDef = {
  op: 'shape_probe_effect',
  family: 'effect',
  allowedIn: ['map'],
  params: [{ key: 'v', label: 'v', type: { kind: 'static', accepted: ['List<List<at>>'] } }],
  provides: { unit: true },
  display: { label: 'p', template: [{ kind: 'param', key: 'v' }] },
  execute: () => undefined,
};
registerComponent(def);

function docFor(params: Record<string, unknown>) {
  return {
    trigger_schema_version: 4,
    triggers: [
      {
        id: 't1',
        when: { op: 'turn_start', params: { turn: { kind: 'literal', value: 1 } } },
        effects: [{ op: 'shape_probe_effect', params }],
        priority: 0,
        once: false,
        repeatable: false,
      },
    ],
  };
}

function codesFor(value: { kind: 'literal'; type?: string; value: unknown }): string[] {
  return validateDocumentV4(docFor({ v: value }) as never, { context: 'map' }).map((item) => item.code);
}

function combosFor(value: { kind: 'literal'; type?: string; value: unknown }): unknown[] {
  const combos: ResolvedParams[] = [];
  forEachCombination(
    resolveParams(def, { op: def.op, params: { v: value } } as never, {} as never),
    (params: ResolvedParams) => {
      combos.push(params);
    },
  );
  return combos.map((params) => {
    const requirement = params.v;
    return requirement?.kind === 'list'
      ? { kind: 'list', value: requirement.values }
      : { kind: 'scalar', value: requirement?.kind === 'value' ? requirement.value : undefined };
  });
}

describe('任意类型的值形态（不依赖类型枚举）', () => {
  it('规格自检通过', () => {
    expect(validateComponent(def).map((item) => item.code)).toEqual([]);
  });

  it('T 本身（at）→ 报错', () => {
    expect(codesFor({ kind: 'literal', type: 'at', value: 'x' })).toContain('trigger.instance.value_type');
  });

  it('List<at> → 报错', () => {
    expect(codesFor({ kind: 'literal', type: 'List<at>', value: ['x'] })).toContain('trigger.instance.list_shape');
  });

  it('List<List<at>> → 直填，一个组合', () => {
    const value = { kind: 'literal' as const, type: 'List<List<at>>', value: [['x', 'y'], ['z']] };
    expect(codesFor(value)).toEqual([]);
    expect(combosFor(value)).toEqual([{ kind: 'list', value: [['x', 'y'], ['z']] }]);
  });

  it('List<List<List<at>>> → 升格：外层每个元素（List<List<at>>）各一次', () => {
    const value = { kind: 'literal' as const, type: 'List<List<List<at>>>', value: [[['x']], [['y', 'z']]] };
    expect(codesFor(value)).toEqual([]);
    expect(combosFor(value)).toEqual([
      { kind: 'list', value: [['x']] },
      { kind: 'list', value: [['y', 'z']] },
    ]);
  });

  it('无标签时按层数推断：层数相同直填、多一层升格', () => {
    expect(codesFor({ kind: 'literal', value: [['x'], ['y']] })).toEqual([]);
    expect(codesFor({ kind: 'literal', value: [[['x']]] })).toEqual([]);
    expect(combosFor({ kind: 'literal', value: [[['x']], [['y']]] })).toHaveLength(2);
    // 少一层（List<at>）仍报错
    expect(codesFor({ kind: 'literal', value: ['x'] })).toContain('trigger.instance.list_shape');
  });
});
