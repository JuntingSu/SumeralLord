// 参数关系 DSL：语法、spec 校验、* / + 展开、条件量化（根 + 取与、根 * 取或）。
// 用本文件内注册的临时代理 op 验证，不依赖任何既有 op。
import { describe, expect, it } from 'vitest';
import type {
  ComponentDef,
  EffectDef,
  ConditionDef,
  ParamDef,
  ParamRequirement,
  ResolvedParams,
  TriggerEvalContext,
  ValueDef,
} from '../src/trigger/index.js';
import {
  MAX_PARAM_COMBINATIONS,
  collectParamRelationKeys,
  evaluateConditionNode,
  evaluateValueNode,
  executeEffectNode,
  ParamRelationError,
  parseParamRelation,
  registerComponent,
  relationCombinations,
  validateComponent,
} from '../src/trigger/index.js';

// ---------- 测试用具 ----------

function intParam(key: string, extra: Partial<ParamDef> = {}): ParamDef {
  return { key, type: { kind: 'static', accepted: ['int'] }, ...extra };
}

function probeParams(keys: string[]): ParamDef[] {
  return keys.map((key) => intParam(key));
}

function displayOf(keys: string[]): ComponentDef['display'] {
  return {
    label: 'probe',
    template: keys.map((key) => ({ kind: 'param' as const, key })),
  };
}

function effectDef(keys: string[], relation: string): EffectDef {
  return {
    op: 'rel_probe_effect',
    family: 'effect',
    allowedIn: ['map'],
    params: probeParams(keys),
    paramRelation: relation,
    provides: { unit: true },
    display: displayOf(keys),
    execute: () => undefined,
  };
}

function scalar(value: unknown): ParamRequirement {
  return { kind: 'scalar', value: value as never };
}

function list(values: unknown[]): ParamRequirement {
  return { kind: 'list', values: values as never };
}

/** 把组合压成可断言的标量元组（按给定 key 顺序）。 */
function tuples(combos: ResolvedParams[] | undefined, keys: string[]): unknown[][] {
  return (combos ?? []).map((combo) =>
    keys.map((key) => {
      const param = combo[key];
      if (param?.kind === 'value') return param.value;
      if (param?.kind === 'list') return param.values;
      return undefined;
    }),
  );
}

// 临时 op：只在当前测试文件内注册，不进入 BUILTIN_COMPONENTS / gen:ops。
const effectCalls: ResolvedParams[] = [];

registerComponent({
  op: 'rel_probe_effect',
  family: 'effect',
  allowedIn: ['map'],
  params: probeParams(['a', 'b']),
  paramRelation: 'a+b',
  provides: { unit: true },
  display: displayOf(['a', 'b']),
  execute: (_ctx, params) => {
    effectCalls.push(params);
  },
} satisfies EffectDef);

registerComponent({
  op: 'rel_probe_value',
  family: 'value',
  allowedIn: ['map'],
  params: probeParams(['a', 'b']),
  paramRelation: 'a+b',
  provides: { value: { kind: 'const', type: 'int' } },
  display: displayOf(['a', 'b']),
  resolve: (_ctx, params) => {
    const a = params.a?.kind === 'value' ? params.a.value : null;
    const b = params.b?.kind === 'value' ? params.b.value : null;
    return typeof a === 'number' && typeof b === 'number' ? { ok: true, value: a + b } : { ok: false };
  },
} satisfies ValueDef);

registerComponent({
  op: 'rel_probe_condition',
  family: 'condition',
  allowedIn: ['map'],
  params: probeParams(['x', 'y']),
  paramRelation: 'x+y',
  provides: { bool: true },
  display: displayOf(['x', 'y']),
  evaluate: (_ctx, params) => {
    const x = params.x?.kind === 'value' ? params.x.value : undefined;
    const y = params.y?.kind === 'value' ? params.y.value : undefined;
    return x === y;
  },
} satisfies ConditionDef);

registerComponent({
  op: 'rel_probe_condition_product',
  family: 'condition',
  allowedIn: ['map'],
  params: probeParams(['x', 'y']),
  paramRelation: 'x*y',
  provides: { bool: true },
  display: displayOf(['x', 'y']),
  evaluate: (_ctx, params) => {
    const x = params.x?.kind === 'value' ? params.x.value : undefined;
    const y = params.y?.kind === 'value' ? params.y.value : undefined;
    return x === y;
  },
} satisfies ConditionDef);

function conditionCtx(): TriggerEvalContext {
  return {
    state: {},
    beforeState: {},
    delta: undefined,
    transition: undefined,
    fired: undefined,
    mode: 'consumer',
    selfTile: undefined,
    services: {
      evaluateValue: () => ({ ok: false }),
      evaluateCondition: () => ({ bool: false }),
      executeEffects: () => undefined,
    },
  } as unknown as TriggerEvalContext;
}

// ---------- 语法 ----------

describe('参数关系语法', () => {
  it('* 优先于 +，同级左结合', () => {
    expect(parseParamRelation('a + b*c + d')).toEqual({
      kind: 'zip',
      items: [
        { kind: 'param', key: 'a' },
        { kind: 'product', items: [{ kind: 'param', key: 'b' }, { kind: 'param', key: 'c' }] },
        { kind: 'param', key: 'd' },
      ],
    });
    expect(parseParamRelation('a*b+c')).toEqual({
      kind: 'zip',
      items: [
        { kind: 'product', items: [{ kind: 'param', key: 'a' }, { kind: 'param', key: 'b' }] },
        { kind: 'param', key: 'c' },
      ],
    });
  });

  it('括号改变结合', () => {
    expect(parseParamRelation('(a+b)*c')).toEqual({
      kind: 'product',
      items: [
        { kind: 'zip', items: [{ kind: 'param', key: 'a' }, { kind: 'param', key: 'b' }] },
        { kind: 'param', key: 'c' },
      ],
    });
  });

  it('收集引用到的参数', () => {
    expect(collectParamRelationKeys(parseParamRelation('a + b*c + d'))).toEqual(['a', 'b', 'c', 'd']);
  });

  it('语法错误抛出 ParamRelationError', () => {
    for (const text of ['', '   ', 'a +', 'a *', 'a b', 'a + * b', '(a+b', '1a', 'a$b']) {
      expect(() => parseParamRelation(text), text).toThrow(ParamRelationError);
    }
  });
});

// ---------- spec 校验 ----------

describe('参数关系 spec 校验', () => {
  function codes(def: ComponentDef): string[] {
    return validateComponent(def)
      .map((item) => item.code)
      .filter((code) => code.startsWith('trigger.spec.relation_'));
  }

  it('合法关系零关系类 issue', () => {
    expect(codes(effectDef(['a', 'b', 'c', 'd'], 'a + b*c + d'))).toEqual([]);
  });

  it('引用不存在 / 重复 / 覆盖不全', () => {
    expect(codes(effectDef(['a', 'b'], 'a + zzz'))).toContain('trigger.spec.relation_key');
    expect(codes(effectDef(['a', 'b'], 'a + a*b'))).toContain('trigger.spec.relation_duplicate');
    expect(codes(effectDef(['a', 'b', 'c'], 'a*b'))).toContain('trigger.spec.relation_coverage');
  });

  it('不可展开参数不能进关系式', () => {
    const structural = effectDef(['a', 'b'], 'a + b');
    structural.params[1] = intParam('b', { listable: false });
    expect(codes(structural)).toContain('trigger.spec.relation_operand');

    const dynamic = effectDef(['a', 'args'], 'a + args');
    dynamic.params[1] = {
      key: 'args',
      type: { kind: 'dynamic', type: { kind: 'const', type: 'unit' } },
      dynamicGroup: 'pathArgs',
      listable: false,
      literalAllowed: false,
    };
    dynamic.display = displayOf(['a']);
    expect(codes(dynamic)).toContain('trigger.spec.relation_operand');
  });

  it('List<T> 参数可以进关系式，且必须被覆盖', () => {
    const listDef = effectDef(['a', 'b'], 'a + b');
    listDef.params[1] = { key: 'b', type: { kind: 'static', accepted: ['List<int>'] } };
    expect(codes(listDef)).toEqual([]);

    const uncovered = effectDef(['a', 'b'], 'a');
    uncovered.params[1] = { key: 'b', type: { kind: 'static', accepted: ['List<int>'] } };
    expect(codes(uncovered)).toContain('trigger.spec.relation_coverage');
  });

  it('语法错误变成 issue 而不是抛出', () => {
    expect(codes(effectDef(['a', 'b'], 'a +'))).toContain('trigger.spec.relation_syntax');
  });

  it('同一参数不能同时声明 A 与 List<A>', () => {
    const conflict = effectDef(['a', 'b'], 'a + b');
    conflict.params[1] = {
      key: 'b',
      type: { kind: 'static', accepted: ['int', 'List<int>'], defaultType: 'int' },
    };
    const all = validateComponent(conflict).map((item) => item.code);
    expect(all).toContain('trigger.spec.param_list_conflict');
  });
});

// ---------- 展开 ----------

describe('* 笛卡尔积', () => {
  const def = effectDef(['a', 'b'], 'a*b');

  it('左侧变化慢、右侧变化快', () => {
    expect(tuples(relationCombinations(def, { a: list([1, 2]), b: list([10, 20]) }), ['a', 'b'])).toEqual([
      [1, 10],
      [1, 20],
      [2, 10],
      [2, 20],
    ]);
  });

  it('标量不放大组合数', () => {
    expect(tuples(relationCombinations(def, { a: scalar(5), b: list([10, 20]) }), ['a', 'b'])).toEqual([
      [5, 10],
      [5, 20],
    ]);
  });
});

describe('+ 下标配对', () => {
  const def = effectDef(['a', 'b'], 'a+b');

  it('按最短一侧截断', () => {
    expect(tuples(relationCombinations(def, { a: list([1, 2, 3]), b: list([10, 20]) }), ['a', 'b'])).toEqual([
      [1, 10],
      [2, 20],
    ]);
  });

  it('标量视为长度 1，直接截断到一次', () => {
    expect(tuples(relationCombinations(def, { a: scalar(5), b: list([10, 20]) }), ['a', 'b'])).toEqual([[5, 10]]);
  });

  it('空列表不产生组合', () => {
    expect(relationCombinations(def, { a: list([]), b: list([10]) })).toEqual([]);
  });

  it('失败的值组件（none）整体不执行', () => {
    expect(relationCombinations(def, { a: list([1]), b: { kind: 'none' } })).toEqual([]);
  });
});

describe('混合与边界', () => {
  it('a + b*c + d：先积后配对，再按下标截断', () => {
    const def = effectDef(['a', 'b', 'c', 'd'], 'a + b*c + d');
    expect(
      tuples(
        relationCombinations(def, {
          a: list([1, 2, 3]),
          b: list([10, 20]),
          c: list([100, 200, 300]),
          d: list([7, 8]),
        }),
        ['a', 'b', 'c', 'd'],
      ),
    ).toEqual([
      [1, 10, 100, 7],
      [2, 10, 200, 8],
    ]);
  });

  it('超上限按遍历顺序静默截断', () => {
    const def = effectDef(['a', 'b', 'c'], 'a*b*c');
    const axis = Array.from({ length: 20 }, (_, index) => index);
    const combos = relationCombinations(def, { a: list(axis), b: list(axis), c: list(axis) }) ?? [];
    expect(combos).toHaveLength(MAX_PARAM_COMBINATIONS);
    expect(tuples([combos[0]], ['a', 'b', 'c'])).toEqual([[0, 0, 0]]);
    // 第 1024 项：c 最内层（20），第 51 组 (a,b) 的第 3 个 c → a2、b11、c3。
    expect(tuples([combos[1023]], ['a', 'b', 'c'])).toEqual([[2, 11, 3]]);
  });

  it('pin 把参数钉成标量：与 + 组合时截断到一次', () => {
    const def = effectDef(['a', 'b'], 'a+b');
    expect(tuples(relationCombinations(def, { a: list([1, 2]), b: list([10, 20]) }, { b: scalar(99) }), ['a', 'b'])).toEqual([
      [1, 99],
    ]);
  });

  it('未声明关系时返回 undefined（调用方走旧笛卡尔积）', () => {
    const plain = effectDef(['a', 'b'], '');
    delete plain.paramRelation;
    expect(relationCombinations(plain, { a: list([1, 2]) })).toBeUndefined();
  });
});

describe('List<T> 参数的列表值', () => {
  function listDef(keys: string[], relation: string): EffectDef {
    return {
      op: 'rel_probe_list_effect',
      family: 'effect',
      allowedIn: ['map'],
      params: keys.map((key) => ({ key, type: { kind: 'static' as const, accepted: ['List<int>'] } })),
      paramRelation: relation,
      provides: { unit: true },
      display: displayOf(keys),
      execute: () => undefined,
    };
  }

  it('收到 List<T>：整表直填，长度 1', () => {
    const def = listDef(['a'], 'a');
    const combos = relationCombinations(def, { a: list([1, 2]) }) ?? [];
    expect(tuples(combos, ['a'])).toEqual([[[1, 2]]]);
  });

  it('收到 List<List<T>>：按外层逐项升格，每项仍是 List<T>', () => {
    const def = listDef(['a'], 'a');
    const combos = relationCombinations(def, { a: list([[1, 2], [3]]) }) ?? [];
    expect(tuples(combos, ['a'])).toEqual([[[1, 2]], [[3]]]);
  });

  it('List<T> 参数也能进 + / * 并按下标配对', () => {
    const def = listDef(['a', 'b'], 'a + b');
    const combos = relationCombinations(def, {
      a: list([[1, 2], [3, 4]]),
      b: list([[10], [20]]),
    }) ?? [];
    expect(tuples(combos, ['a', 'b'])).toEqual([
      [[1, 2], [10]],
      [[3, 4], [20]],
    ]);
  });

  it('混合：List<T> 升格 与 标量参数升格 按下标配对', () => {
    const mixed = effectDef(['a', 'b'], 'a + b');
    mixed.params[0] = { key: 'a', type: { kind: 'static', accepted: ['List<int>'] } };
    const combos = relationCombinations(mixed, {
      a: list([[1, 2], [3]]),
      b: list([10, 20]),
    }) ?? [];
    expect(tuples(combos, ['a', 'b'])).toEqual([
      [[1, 2], 10],
      [[3], 20],
    ]);
  });

  it('整表直填的值在 + 里视为长度 1（截断），在 * 里只是不放大组合数', () => {
    const zipDef = effectDef(['a', 'b'], 'a + b');
    zipDef.params[0] = { key: 'a', type: { kind: 'static', accepted: ['List<int>'] } };
    expect(
      tuples(relationCombinations(zipDef, { a: list([1, 2]), b: list([10, 20]) }), ['a', 'b']),
    ).toEqual([[[1, 2], 10]]);

    const productDef = effectDef(['a', 'b'], 'a * b');
    productDef.params[0] = { key: 'a', type: { kind: 'static', accepted: ['List<int>'] } };
    expect(
      tuples(relationCombinations(productDef, { a: list([1, 2]), b: list([10, 20]) }), ['a', 'b']),
    ).toEqual([
      [[1, 2], 10],
      [[1, 2], 20],
    ]);
  });

  it('空列表：升格 → 不产生组合；整表直填 → 一个组合', () => {
    const promoted = effectDef(['a', 'b'], 'a + b');
    expect(relationCombinations(promoted, { a: list([]), b: list([10]) })).toEqual([]);

    const direct = effectDef(['a', 'b'], 'a + b');
    direct.params[0] = { key: 'a', type: { kind: 'static', accepted: ['List<int>'] } };
    expect(tuples(relationCombinations(direct, { a: list([]), b: list([10]) }), ['a', 'b'])).toEqual([[[], 10]]);
  });

  it('List<T> 的 a + b*c + d 也符合"先积后配对"', () => {
    const def = effectDef(['a', 'b', 'c', 'd'], 'a + b*c + d');
    for (const param of def.params) {
      (param as { type: { kind: 'static'; accepted: string[] } }).type = {
        kind: 'static',
        accepted: ['List<int>'],
      };
    }
    const combos = relationCombinations(def, {
      a: list([[1], [2], [3]]),
      b: list([[10], [20]]),
      c: list([[100], [200], [300]]),
      d: list([[7], [8]]),
    }) ?? [];
    expect(tuples(combos, ['a', 'b', 'c', 'd'])).toEqual([
      [[1], [10], [100], [7]],
      [[2], [10], [200], [8]],
    ]);
  });
});

// ---------- 效果 ----------

describe('效果执行顺序', () => {
  it('临时代理 op：+ 按下标配对逐次执行', () => {
    effectCalls.length = 0;
    executeEffectNode(
      {
        op: 'rel_probe_effect',
        params: { a: { kind: 'literal', value: [1, 2, 3] }, b: { kind: 'literal', value: [10, 20] } },
      },
      conditionCtx(),
    );
    expect(tuples(effectCalls, ['a', 'b'])).toEqual([
      [1, 10],
      [2, 20],
    ]);
  });
});


// ---------- 值组件 ----------

describe('值组件的关系展开', () => {
  it('+ 的每个组合各产出一个值，汇总成列表', () => {
    expect(
      evaluateValueNode(
        {
          op: 'rel_probe_value',
          params: { a: { kind: 'literal', value: [1, 2, 3] }, b: { kind: 'literal', value: [10, 20] } },
        },
        conditionCtx(),
      ),
    ).toEqual({ ok: true, value: [11, 22] });
  });
});

// ---------- 嵌套关系形状 ----------

describe('嵌套关系的组合形状', () => {
  it('((a+b)*c)+(d*e)：先积后配对，取最短', () => {
    const def = effectDef(['a', 'b', 'c', 'd', 'e'], '((a+b)*c)+(d*e)');
    const combos = relationCombinations(def, {
      a: list([1, 2, 3]),
      b: list([10, 20]),
      c: list([100, 200]),
      d: list([7]),
      e: list([8, 9]),
    });
    expect(tuples(combos, ['a', 'b', 'c', 'd', 'e'])).toEqual([
      [1, 10, 100, 7, 8],
      [1, 10, 200, 7, 9],
    ]);
  });

  it('(a+b)*(c+d)：两个 zip 做笛卡尔积', () => {
    const def = effectDef(['a', 'b', 'c', 'd'], '(a+b)*(c+d)');
    const combos = relationCombinations(def, {
      a: list([1, 2]),
      b: list([10, 20]),
      c: list([100, 200]),
      d: list([7, 8]),
    });
    expect(tuples(combos, ['a', 'b', 'c', 'd'])).toEqual([
      [1, 10, 100, 7],
      [1, 10, 200, 8],
      [2, 20, 100, 7],
      [2, 20, 200, 8],
    ]);
  });
});

// ---------- 条件 ----------

describe('条件量化（无通配）', () => {
  const ctx = conditionCtx();

  it('+ 只在下标配对里找真：不同下标不算', () => {
    // x=[1,2], y=[2,1]：zip 得 (1,2)(2,1) 全假；全积则会有 (1,1)(2,2) 为真。
    expect(
      evaluateConditionNode(
        { op: 'rel_probe_condition', params: { x: { kind: 'literal', value: [1, 2] }, y: { kind: 'literal', value: [2, 1] } } },
        ctx,
      ).bool,
    ).toBe(false);
  });

  it('* 仍有全积：任意组合为真即真', () => {
    expect(
      evaluateConditionNode(
        {
          op: 'rel_probe_condition_product',
          params: { x: { kind: 'literal', value: [1, 2] }, y: { kind: 'literal', value: [2, 1] } },
        },
        ctx,
      ).bool,
    ).toBe(true);
  });

  it('+ 里标量截断到下标 0', () => {
    // x=[2,1], y=1：zip 只取 (2,1) → 假；若广播到每个下标则会取到 (1,1) → 真。
    expect(
      evaluateConditionNode(
        { op: 'rel_probe_condition', params: { x: { kind: 'literal', value: [2, 1] }, y: { kind: 'literal', value: 1 } } },
        ctx,
      ).bool,
    ).toBe(false);
  });
});
