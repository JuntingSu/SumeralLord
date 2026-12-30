// state_assert / state_value：gamestate 字段声明、隐式投影、比较裁剪与路径参数校验。
import { describe, expect, it } from 'vitest';
import {
  allGamestateFields,
  gamestateArgTypes,
  gamestateListType,
  gamestateQuantifier,
  gamestateValueType,
  getComponent,
  makeContext,
  normalizeComponentNode,
  stateCompareValues,
  statePathArgTypes,
  statePathValueType,
  validateGamestateRegistry,
  validateTrigger,
} from '../src/trigger/index.js';
import type { ComponentNodeObject, ValidationIssue } from '../src/trigger/index.js';

const CTX = makeContext({ context: 'map', triggerIds: ['t1'] });

const OWNER_PATH = 'gamestate.tiles.{tile}.soldier.owner';
const FOG_PATH = 'gamestate.tiles.{tile}.fog';
const POINTS_PATH = 'gamestate.forces.{seat}.points';

function stateAssert(params: Record<string, unknown>) {
  return { op: 'state_assert', params } as ComponentNodeObject;
}

function triggerWith(when: ComponentNodeObject) {
  return {
    id: 't1',
    when: {
      op: 'and',
      params: {},
      slots: {
        items: [{ op: 'turn_start', params: { turn: { kind: 'literal', type: 'int', value: 1 } } }, when],
      },
    },
    effects: [],
  } as never;
}

function codes(when: ComponentNodeObject): string[] {
  return validateTrigger(triggerWith(when), CTX)
    .filter((issue) => issue.severity === 'error')
    .map((issue) => issue.code);
}

function args(fields: Record<string, unknown>) {
  return { kind: 'args', fields };
}

const ANY_SEAT = { kind: 'value', node: { op: 'any_value', params: {} } };

function assertAny(): ComponentNodeObject {
  return stateAssert({
    path: { kind: 'literal', value: POINTS_PATH },
    args: args({ seat: ANY_SEAT }),
    cmp: { kind: 'literal', value: '=' },
    value: { kind: 'literal', type: 'int', value: 2 },
  });
}

/** 把条件包成 condition_value 放进效果的 List 槽。 */
function listSlotTrigger(effectOp: string, param: string): never {
  return {
    id: 't2',
    when: { op: 'turn_start', params: { turn: { kind: 'literal', type: 'int', value: 1 } } },
    effects: [
      {
        op: effectOp,
        params: {
          [param]: {
            kind: 'value',
            node: { op: 'condition_value', params: {}, slots: { condition: assertAny() } },
          },
        },
      },
    ],
  } as never;
}

describe('gamestate 字段声明', () => {
  it('注册表自检通过', () => {
    expect(validateGamestateRegistry()).toEqual([]);
    expect(allGamestateFields().length).toBe(29);
  });

  it('值类型 / 参数类型 / 可量化维度 / 列表类型都由声明给出', () => {
    expect(gamestateValueType(POINTS_PATH)).toBe('int');
    expect(gamestateArgTypes(POINTS_PATH)).toEqual({ seat: 'seat' });
    expect(gamestateQuantifier(POINTS_PATH)?.name).toBe('seat');
    expect(gamestateListType(POINTS_PATH)).toBe('List<seat>');

    expect(gamestateValueType(OWNER_PATH)).toBe('owner');
    expect(gamestateListType(OWNER_PATH)).toBe('List<tile>');

    expect(gamestateValueType('gamestate.turn')).toBe('int');
    expect(gamestateQuantifier('gamestate.turn')).toBeUndefined();
    expect(gamestateListType('gamestate.turn')).toBeUndefined();
  });

  it('路径辅助函数与声明一致', () => {
    expect(statePathValueType(OWNER_PATH)).toBe('owner');
    expect(statePathValueType('gamestate.tiles.{tile}.soldier.strength')).toBeUndefined();
    expect(statePathArgTypes(FOG_PATH)).toEqual({ tile: 'tile' });
    expect(statePathArgTypes('gamestate.unknown')).toBeUndefined();
  });

  it('比较算子按声明类型裁剪', () => {
    expect(stateCompareValues('int')).toEqual(['=', '!=', '>', '<', '>=', '<=', 'changed']);
    expect(stateCompareValues('bool')).toEqual(['=', '!=', 'changed']);
    expect(stateCompareValues('owner')).toEqual(['=', '!=', 'changed']);
  });
});

describe('state_assert 校验', () => {
  const base = {
    path: { kind: 'literal', value: OWNER_PATH },
    args: args({ tile: { kind: 'literal', type: 'tile', value: 0 } }),
    cmp: { kind: 'literal', value: '=' },
  };

  it('owner 路径的预期值可用 owner 或历史写法 Nullable<seat>', () => {
    expect(codes(stateAssert({ ...base, value: { kind: 'literal', type: 'owner', value: 1 } }))).toEqual([]);
    expect(
      codes(stateAssert({ ...base, value: { kind: 'literal', type: 'Nullable<seat>', value: 1 } })),
    ).toEqual([]);
  });

  it('非 int 路径不允许大小比较', () => {
    const bools = stateAssert({
      path: { kind: 'literal', value: 'gamestate.finished' },
      cmp: { kind: 'literal', value: '>' },
      value: { kind: 'literal', type: 'bool', value: true },
    });
    expect(codes(bools)).toContain('trigger.instance.cmp_kind');
  });

  it('cmp=changed 时预期值必须缺省', () => {
    const changed = stateAssert({
      ...base,
      cmp: { kind: 'literal', value: 'changed' },
      value: { kind: 'literal', type: 'owner', value: 1 },
    });
    expect(codes(changed)).toContain('trigger.instance.param_inactive');

    const clean = stateAssert({ ...base, cmp: { kind: 'literal', value: 'changed' } });
    expect(codes(clean)).toEqual([]);
  });

  it('路径参数不支持列表；通配在可量化维度上隐式投影', () => {
    const list = stateAssert({
      path: { kind: 'literal', value: FOG_PATH },
      args: args({ tile: { kind: 'literal', type: 'List<tile>', value: [0, 1] } }),
      cmp: { kind: 'literal', value: '=' },
      value: { kind: 'literal', type: 'bool', value: true },
    });
    expect(codes(list)).toContain('trigger.instance.args_list');

    // 任意座次不再需要额外声明投影。
    expect(codes(assertAny())).toEqual([]);
  });

  it('state_value 的路径参数不能选“任意”', () => {
    const valueNode = {
      op: 'state_value',
      params: {
        path: { kind: 'literal', value: POINTS_PATH },
        args: args({ seat: ANY_SEAT }),
        at: { kind: 'literal', type: 'stateAt', value: 'current' },
      },
    } as ComponentNodeObject;
    const trigger = {
      id: 't2',
      when: { op: 'turn_start', params: { turn: { kind: 'literal', type: 'int', value: 1 } } },
      effects: [
        {
          op: 'show_text',
          params: {
            text_id: { kind: 'literal', type: 'textId', value: 't' },
            text: { kind: 'value', node: valueNode },
            placement: { kind: 'literal', type: 'position', value: 1 },
          },
        },
      ],
    } as never;
    const found = validateTrigger(trigger, CTX).map((issue) => issue.code);
    expect(found).toContain('trigger.instance.any_arg_not_quantifiable');
  });

  it('旧实例字段 listFromArg 被拒绝', () => {
    const legacy = { ...assertAny(), listFromArg: 'seat' } as ComponentNodeObject;
    expect(codes(legacy)).toContain('trigger.instance.legacy_field');
  });

  it('condition_value 进 List 槽时校验元素类型', () => {
    const ok = validateTrigger(listSlotTrigger('set_turn_order', 'order'), CTX).map((issue) => issue.code);
    expect(ok).not.toContain('trigger.instance.list_type');

    const bad = validateTrigger(listSlotTrigger('set_fog', 'reveal'), CTX).map((issue) => issue.code);
    expect(bad).toContain('trigger.instance.list_type');
  });

  it('序列化时丢弃未激活的预期值', () => {
    const def = getComponent('condition', 'state_assert');
    if (!def) throw new Error('missing state_assert');
    const normalized = normalizeComponentNode(
      stateAssert({
        path: { kind: 'literal', value: OWNER_PATH },
        args: args({ tile: { kind: 'literal', type: 'tile', value: 0 } }),
        cmp: { kind: 'literal', value: 'changed' },
        value: { kind: 'literal', type: 'owner', value: 1 },
      }),
      def,
    );
    expect(normalized.params.value).toBeUndefined();
  });
});
