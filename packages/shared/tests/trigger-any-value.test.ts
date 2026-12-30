// any_value：通配值由值组件产生，类型取槽位；只能填条件参数；关系里不占维度（广播）。
import { describe, expect, it } from 'vitest';
import type { ComponentNode, ConditionDef, ParamDef, ResolvedParams } from '../src/trigger/index.js';
import {
  evaluateConditionNode,
  forEachCombination,
  isAnyValue,
  registerComponent,
  resolveParams,
  validateComponent,
  validateDocumentV4,
} from '../src/trigger/index.js';

const anyNode = (): { kind: 'value'; node: ComponentNode } => ({
  kind: 'value',
  node: { op: 'any_value', params: {} },
});

const intParam = (key: string): ParamDef => ({ key, type: { kind: 'static', accepted: ['int'] } });

function probeDef(relation: string): ConditionDef {
  return {
    op: `any_probe_${relation === 'a+b' ? 'zip' : 'product'}`,
    family: 'condition',
    allowedIn: ['map'],
    params: [intParam('a'), intParam('b')],
    paramRelation: relation,
    provides: { bool: true },
    display: { label: 'p', template: [{ kind: 'param', key: 'a' }, { kind: 'param', key: 'b' }] },
    // a 是通配时视为不约束；b 必须 ≥ 1。
    evaluate: (_ctx, params) => {
      if (params.b?.kind !== 'value') return false;
      return typeof params.b.value === 'number' && params.b.value >= 1;
    },
  };
}

registerComponent(probeDef('a+b'));
registerComponent(probeDef('a*b'));

function docWith(condition: ComponentNode): Record<string, unknown> {
  return {
    trigger_schema_version: 4,
    triggers: [
      {
        id: 't1',
        when: condition,
        effects: [],
        priority: 0,
        once: false,
        repeatable: false,
      },
    ],
  };
}

function codes(doc: Record<string, unknown>): string[] {
  return validateDocumentV4(doc as never, { context: 'map' }).map((item) => item.code);
}

const zipNode = (params: Record<string, unknown>): ComponentNode => ({
  op: 'any_probe_zip',
  params: params as never,
});
const productNode = (params: Record<string, unknown>): ComponentNode => ({
  op: 'any_probe_product',
  params: params as never,
});

const ctx = {
  state: {},
  beforeState: {},
  mode: 'consumer',
  cidTable: new Map(),
  triggerIds: [],
  valueCache: new Map(),
  refStack: new Set(),
} as never;

describe('any_value 识别与校验', () => {
  it('isAnyValue 只认 any_value 值组件', () => {
    expect(isAnyValue(anyNode())).toBe(true);
    expect(isAnyValue({ kind: 'literal', value: 1 })).toBe(false);
    expect(isAnyValue({ kind: 'value', node: { op: 'current_player', params: {} } })).toBe(false);
  });

  it('条件参数可以绑通配', () => {
    expect(codes(docWith(zipNode({ a: anyNode(), b: { kind: 'literal', value: 1 } })))).toEqual([]);
  });

  it('effect 参数不能绑通配', () => {
    const doc = {
      trigger_schema_version: 4,
      triggers: [
        {
          id: 't1',
          when: { op: 'turn_start', params: { turn: { kind: 'literal', value: 1 } } },
          effects: [
            {
              op: 'spawn_soldier',
              params: {
                tile: { kind: 'literal', value: 0 },
                force: anyNode(),
                strength: { kind: 'literal', value: 1 },
                movement: { kind: 'literal', value: false },
              },
            },
          ],
          priority: 0,
          once: false,
          repeatable: false,
        },
      ],
    };
    expect(codes(doc)).toContain('trigger.instance.any_not_condition');
  });

  it('列表参数不能绑通配；动态参数不能绑通配', () => {
    const listDef: ConditionDef = {
      op: 'any_list_probe',
      family: 'condition',
      allowedIn: ['map'],
      params: [{ key: 'x', type: { kind: 'static', accepted: ['List<int>'] } }],
      provides: { bool: true },
      display: { label: 'p', template: [{ kind: 'param', key: 'x' }] },
      evaluate: () => false,
    };
    registerComponent(listDef);
    expect(codes(docWith({ op: 'any_list_probe', params: { x: anyNode() } } as never))).toContain(
      'trigger.instance.any_list',
    );

    const stateAssert = {
      op: 'state_assert',
      params: {
        path: { kind: 'literal', value: 'gamestate.turn' },
        cmp: { kind: 'literal', value: '=' },
        value: anyNode(),
      },
    };
    expect(codes(docWith(stateAssert as never))).toContain('trigger.instance.any_dynamic');
  });

  it('规范自检：any_value 是合法值组件', () => {
    const def = probeDef('a+b');
    expect(validateComponent(def).map((item) => item.code)).toEqual([]);
  });
});

describe('any_value 的运行期形态', () => {
  it('解析为 { kind: any, type: 槽位元素类型 }', () => {
    const def = probeDef('a+b');
    const resolved = resolveParams(
      def,
      { op: def.op, params: { a: anyNode(), b: { kind: 'literal', value: 1 } } } as never,
      ctx,
    );
    expect(resolved.params.a).toEqual({ kind: 'any', type: 'int' });
  });
});

describe('关系里的通配：广播，不占维度', () => {
  const def = probeDef('a+b');

  function combos(params: Record<string, unknown>): ResolvedParams[] {
    const out: ResolvedParams[] = [];
    forEachCombination(
      resolveParams(def, { op: def.op, params } as never, ctx),
      (entry) => out.push(entry),
    );
    return out;
  }

  it('Any + list：列表长度保留，通配出现在每个组合里', () => {
    const result = combos({ a: anyNode(), b: { kind: 'literal', value: [1, 2] } });
    expect(result).toHaveLength(2);
    expect(result.every((entry) => entry.a.kind === 'any')).toBe(true);
    expect(result.map((entry) => (entry.b.kind === 'value' ? entry.b.value : null))).toEqual([1, 2]);
  });

  it('Any + Any：合并为 1 个组合', () => {
    expect(combos({ a: anyNode(), b: anyNode() })).toHaveLength(1);
  });

  it('Any * list：列表长度保留', () => {
    const productDef = probeDef('a*b');
    const out: ResolvedParams[] = [];
    forEachCombination(
      resolveParams(
        productDef,
        { op: productDef.op, params: { a: anyNode(), b: { kind: 'literal', value: [1, 2, 3] } } } as never,
        ctx,
      ),
      (entry) => out.push(entry),
    );
    expect(out).toHaveLength(3);
  });
});

describe('条件量化：根 + 取与、根 * 取或', () => {
  it('根 +：所有 zip 组合都要成立', () => {
    // a=1,b=1 成立；a=2,b=0 不成立（b>=1）→ 与 = false
    expect(
      evaluateConditionNode(
        zipNode({ a: { kind: 'literal', value: [1, 2] }, b: { kind: 'literal', value: [1, 0] } }),
        ctx,
      ).bool,
    ).toBe(false);
    // 全部成立
    expect(
      evaluateConditionNode(
        zipNode({ a: { kind: 'literal', value: [1, 2] }, b: { kind: 'literal', value: [1, 3] } }),
        ctx,
      ).bool,
    ).toBe(true);
  });

  it('根 *：任一组合成立即可', () => {
    expect(
      evaluateConditionNode(
        productNode({ a: { kind: 'literal', value: [1, 2] }, b: { kind: 'literal', value: [0, 1] } }),
        ctx,
      ).bool,
    ).toBe(true);
  });

  it('空列表 → false（与空不取真空真）', () => {
    expect(
      evaluateConditionNode(
        zipNode({ a: { kind: 'literal', value: [] }, b: { kind: 'literal', value: [1] } }),
        ctx,
      ).bool,
    ).toBe(false);
  });

  it('通配不改变根算子的与/或', () => {
    // 根 +：a 通配、b=[1,0] → 逐项 b>=1：false（第二项）→ 与 = false
    expect(
      evaluateConditionNode(
        zipNode({ a: anyNode(), b: { kind: 'literal', value: [1, 0] } }),
        ctx,
      ).bool,
    ).toBe(false);
    // 根 *：同一组值 → 或 = true
    expect(
      evaluateConditionNode(
        productNode({ a: anyNode(), b: { kind: 'literal', value: [1, 0] } }),
        ctx,
      ).bool,
    ).toBe(true);
  });
});
