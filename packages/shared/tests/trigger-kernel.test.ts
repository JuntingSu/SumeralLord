// P1 框架契约：类型目录、op spec、TypeExpr、注册表、样板 op。
import { describe, expect, it } from 'vitest';
import {
  DOMAIN_SOURCES,
  NAMED_TYPES,
  TYPE_IDS,
  acceptsType,
  allComponents,
  anyOf,
  assertRegistryValid,
  conditionListType,
  domainContains,
  domainOptions,
  evalTypeExpr,
  getComponent,
  getTypeDef,
  hasDomainSource,
  intersectAll,
  intersectTypes,
  isAssignable,
  listOf,
  nullableOf,
  paramDefault,
  paramLiteralValue,
  paramSelectedType,
  parseGenericTypeId,
  registerComponent,
  typeDefault,
  validateComponent,
  validateRegistry,
  validateTypeCatalog,
  valueOutputType,
} from '../src/trigger/index.js';
import type {
  ConditionContext,
  ConditionDef,
  EffectContext,
  MapView,
  ParamDef,
  TypeEnv,
  ValueContext,
  WorldTransitionV4,
} from '../src/trigger/index.js';
import { turnStart } from '../src/trigger/ops/condition/turn_start.js';
import { spawnSoldier } from '../src/trigger/ops/effect/spawn_soldier.js';
import { currentPlayer } from '../src/trigger/ops/value/current_player.js';

const MAP_CONTEXT = { context: 'map' as const };
const DEFAULT_CONTEXT = {
  map: fakeMap(),
  context: 'map' as const,
  generateId: (kind: 'text' | 'var') => `${kind}_1`,
};

function fakeMap(): MapView {
  return {
    seats: () => [
      { value: 1, label: 'P1' },
      { value: 2, label: 'P2' },
    ],
    teams: () => [{ value: 10, label: '队 10' }],
    flags: () => [{ value: 1, label: '旗 1' }],
    terrains: () => [{ value: 0, label: '平原' }],
    tiles: () => Array.from({ length: 20 }, (_, index) => ({ value: index, label: `t${index}` })),
    triggers: () => [{ value: 't1', label: 't1' }],
    texts: () => [{ value: 'text_1', label: '文本 1' }],
    vars: () => [{ value: 'var_1', label: '变量 1' }],
    valueCids: () => [],
    paths: () => [{ value: 'gamestate.turn', label: '回合' }],
    geometry: () => ({ rows: 4, columns: 5, cylindrical: false }),
    containsTile: (tile) => Number.isInteger(tile) && tile >= 0 && tile < 20,
  };
}

function paramOf(def: { params: ParamDef[] }, key: string): ParamDef {
  const found = def.params.find((param) => param.key === key);
  if (!found) throw new Error(`missing param ${key}`);
  return found;
}

describe('类型目录', () => {
  it('24 个具名类型，字段自洽，域 resolver 完整', () => {
    expect(TYPE_IDS).toHaveLength(24);
    for (const id of TYPE_IDS) {
      expect(getTypeDef(id)?.id).toBe(id);
    }
    expect(validateTypeCatalog(hasDomainSource)).toEqual([]);
  });

  it('List / Any / Nullable 由构造子解析，未知元素拒绝', () => {
    expect(parseGenericTypeId('List<tile>')).toEqual({ kind: 'List', element: 'tile' });
    expect(listOf('tile')).toBe('List<tile>');
    expect(anyOf('tile')).toBe('Any<tile>');
    expect(nullableOf('seat')).toBe('Nullable<seat>');
    expect(getTypeDef('List<tile>')?.element).toBe('tile');
    expect(getTypeDef('List<List<tile>>')?.element).toBe('List<tile>');
    expect(getTypeDef('Any<nope>')).toBeUndefined();
  });
});

describe('类型偏序', () => {
  it('子类型沿上位闭包赋值', () => {
    expect(isAssignable('tile', 'int')).toBe(true);
    // relativeTile 是偏移类型，不是地块：只能由 relative_tile 显式换算。
    expect(isAssignable('relativeTile', 'tile')).toBe(false);
    expect(isAssignable('relativeTile', 'int')).toBe(false);
    expect(isAssignable('seat', 'owner')).toBe(true);
    expect(isAssignable('owner', 'seat')).toBe(false);
    expect(isAssignable('int', 'tile')).toBe(false);
  });

  it('List 协变；Nullable 只向下兼容；Any 不参与偏序', () => {
    expect(isAssignable('List<tile>', 'List<int>')).toBe(true);
    expect(isAssignable('List<int>', 'List<tile>')).toBe(false);
    expect(isAssignable('seat', 'Nullable<seat>')).toBe(true);
    expect(isAssignable('Nullable<seat>', 'seat')).toBe(false);
    expect(isAssignable('Any<tile>', 'tile')).toBe(false);
    expect(isAssignable('tile', 'Any<tile>')).toBe(false);
  });

  it('accepted 判定：Any 只能显式列出，Any<T> 接受 T 的子类型', () => {
    expect(acceptsType('tile', ['tile', 'Any<tile>'])).toBe(true);
    expect(acceptsType('Any<tile>', ['tile'])).toBe(false);
    expect(acceptsType('Any<tile>', ['Any<tile>'])).toBe(true);
    expect(acceptsType('seat', ['Any<int>'])).toBe(true);
    expect(acceptsType('owner', ['Any<seat>'])).toBe(false);
  });

  it('宏 hole 交集', () => {
    expect(intersectTypes('Any<tile>', 'tile')).toBe('tile');
    expect(intersectTypes('Nullable<seat>', 'seat')).toBe('seat');
    expect(intersectTypes('List<tile>', 'List<int>')).toBe('List<tile>');
    expect(intersectTypes('tile', 'string')).toBeUndefined();
    expect(intersectAll(['Any<int>', 'seat', 'int'])).toBe('seat');
  });
});

describe('TypeExpr', () => {
  const env: TypeEnv = {
    types: { a: 'tile', b: 'int', anyTile: 'tile', tileList: 'List<tile>' },
    modes: { anyTile: 'any' },
    pathTypes: { turn: 'int' },
  };

  it('const / param / listOf / pathType', () => {
    expect(evalTypeExpr({ kind: 'const', type: 'tile' }, env)).toBe('tile');
    expect(evalTypeExpr({ kind: 'param', key: 'a' }, env)).toBe('tile');
    expect(evalTypeExpr({ kind: 'listOf', of: { kind: 'param', key: 'a' } }, env)).toBe('List<tile>');
    expect(evalTypeExpr({ kind: 'pathType', key: 'turn' }, env)).toBe('int');
  });

  it('if 取更一般者；不可比返回 undefined', () => {
    expect(
      evalTypeExpr(
        {
          kind: 'if',
          test: { kind: 'paramIs', key: 'a', type: 'tile' },
          then: { kind: 'const', type: 'tile' },
          else: { kind: 'const', type: 'int' },
        },
        env,
      ),
    ).toBe('int');
    expect(
      evalTypeExpr(
        {
          kind: 'if',
          test: { kind: 'paramIs', key: 'a', type: 'tile' },
          then: { kind: 'const', type: 'tile' },
          else: { kind: 'const', type: 'string' },
        },
        env,
      ),
    ).toBeUndefined();
  });

  it('条件 listFrom 推导 List<T>', () => {
    expect(conditionListType(turnStart, env)).toBeUndefined();
    const withList: ConditionDef = { ...turnStart, op: 'fake_list', listFrom: 'a' };
    expect(conditionListType(withList, env)).toBe('List<tile>');
    expect(conditionListType(withList, { types: { a: 'tile' }, modes: { a: 'any' } })).toBe('List<tile>');
    expect(conditionListType(withList, { types: { a: 'List<tile>' } })).toBe('List<tile>');
  });

  it('值组件 provides', () => {
    expect(valueOutputType(currentPlayer, { types: {} })).toBe('seat');
  });
});

describe('默认值', () => {
  it('类型默认与地图上下文默认', () => {
    expect(typeDefault('tile', DEFAULT_CONTEXT)).toBe(0);
    expect(typeDefault('seat', DEFAULT_CONTEXT)).toBe(1);
    expect(typeDefault('relativeTile', DEFAULT_CONTEXT)).toEqual({ q: 0, r: 0 });
    expect(typeDefault('List<tile>', DEFAULT_CONTEXT)).toEqual([]);
    expect(typeDefault('Nullable<seat>', DEFAULT_CONTEXT)).toBeNull();
    expect(typeDefault('textId', DEFAULT_CONTEXT)).toBe('text_1');
    expect(typeDefault('seat', MAP_CONTEXT)).toBeUndefined();
  });

  it('ParamDef 覆盖类型默认；多类型带 type 标签', () => {
    const turn = paramOf(turnStart, 'turn');
    expect(paramSelectedType(turn)).toBe('int');
    expect(paramDefault(turn, DEFAULT_CONTEXT)).toEqual({ kind: 'value', value: 0 });
    expect(paramLiteralValue(turn, DEFAULT_CONTEXT)).toEqual({
      kind: 'literal',
      type: 'int',
      value: 0,
    });

    const strength = paramOf(spawnSoldier, 'strength');
    expect(paramDefault(strength, DEFAULT_CONTEXT)).toEqual({ kind: 'value', value: 1 });
    expect(paramLiteralValue(strength, DEFAULT_CONTEXT)).toEqual({
      kind: 'literal',
      value: 1,
    });

    const dynamic: ParamDef = {
      key: 'arg',
      type: { kind: 'dynamic', type: { kind: 'const', type: 'tile' } },
    };
    expect(paramDefault(dynamic, DEFAULT_CONTEXT)).toBeUndefined();
  });
});

describe('域 resolver', () => {
  const ctx = { map: fakeMap(), typeId: 'seat' };

  it('11 个域来源齐全', () => {
    for (const key of Object.keys(DOMAIN_SOURCES)) expect(hasDomainSource(key)).toBe(true);
    expect(Object.keys(DOMAIN_SOURCES)).toHaveLength(11);
  });

  it('选项与存在性', () => {
    expect(domainOptions('seat', ctx)).toHaveLength(2);
    expect(domainContains('seat', 1, ctx)).toBe(true);
    expect(domainContains('seat', 99, ctx)).toBe(false);
    expect(domainContains('tile', 19, ctx)).toBe(true);
    expect(domainContains('tile', 20, ctx)).toBe(false);
    expect(domainOptions('owner', ctx).some((option) => option.value === null)).toBe(true);
    expect(domainOptions('int', ctx)).toEqual([]);
  });
});

describe('注册表', () => {
  it('内置组件完整且不重复', () => {
    expect(allComponents()).toHaveLength(51);
    expect(validateRegistry()).toEqual([]);
    expect(() => assertRegistryValid()).not.toThrow();
    expect(getComponent('condition', 'turn_start')).toBe(turnStart);
    expect(getComponent('effect', 'spawn_soldier')).toBe(spawnSoldier);
    expect(getComponent('value', 'current_player')).toBe(currentPlayer);
    expect(() => registerComponent(turnStart)).toThrow(/重复注册/);
  });

  it('缺少 handler / 重复参数 / slot 未渲染都会报错', () => {
    const noHandler = { ...turnStart, op: 'broken_cond', evaluate: undefined } as unknown as ConditionDef;
    expect(validateComponent(noHandler).some((item) => item.code === 'trigger.spec.handler')).toBe(true);

    const duplicate: ConditionDef = {
      ...turnStart,
      op: 'dup_param',
      params: [turnStart.params[0], turnStart.params[0]],
    };
    expect(validateComponent(duplicate).some((item) => item.code === 'trigger.spec.param_duplicate')).toBe(true);

    const missingSlot: ConditionDef = {
      ...turnStart,
      op: 'missing_slot',
      slots: [{ name: 'items', slotKind: 'condition', cardinality: 'list' }],
    };
    expect(validateComponent(missingSlot).some((item) => item.code === 'trigger.spec.slot_usage')).toBe(true);
  });
});

describe('样板 op', () => {
  const transition: WorldTransitionV4 = {
    kind: 'TURN_START',
    seat: 1,
    phase: 'ACTION',
    turn: 3,
    eventIndex: 0,
  };

  function conditionCtx(value?: WorldTransitionV4): ConditionContext {
    return { transition: value, mode: 'consumer' } as unknown as ConditionContext;
  }

  it('turn_start 判定转换与 turn，Any 通配', () => {
    expect(turnStart.evaluate(conditionCtx(transition), { turn: { kind: 'value', value: 3 } })).toBe(true);
    expect(turnStart.evaluate(conditionCtx(transition), { turn: { kind: 'value', value: 2 } })).toBe(false);
    expect(turnStart.evaluate(conditionCtx(transition), { turn: { kind: 'any', type: 'int' } })).toBe(true);
    expect(turnStart.evaluate(conditionCtx(undefined), { turn: { kind: 'value', value: 3 } })).toBe(false);
  });

  it('current_player 优先取 controlledSeat', () => {
    const controlled = { state: { controlledSeat: 2, currentSeat: 1 } } as unknown as ValueContext;
    expect(currentPlayer.resolve(controlled, {})).toEqual({ ok: true, value: 2 });
    const fallback = { state: { controlledSeat: null, currentSeat: 1 } } as unknown as ValueContext;
    expect(currentPlayer.resolve(fallback, {})).toEqual({ ok: true, value: 1 });
  });

  it('spawn_soldier 调 host.spawn，越界 no-op，strength 语义校验', () => {
    const spawned: Array<{ tile: number; soldier: Record<string, unknown> }> = [];
    const ctx = {
      state: {
        tiles: [
          { terrain: 0, soldier: null },
          { terrain: 1, soldier: null },
          { terrain: 2, soldier: null },
        ],
      },
      terrain: { counterOf: (terrain: number) => terrain + 1 },
      spawn: (tile: number, soldier: Record<string, unknown>) => spawned.push({ tile, soldier }),
    } as unknown as EffectContext;

    spawnSoldier.execute(ctx, {
      tile: { kind: 'value', value: 2 },
      force: { kind: 'value', value: 3 },
      strength: { kind: 'value', value: 5 },
      movement: { kind: 'value', value: true },
    });
    expect(spawned).toEqual([
      {
        tile: 2,
        soldier: { owner: 3, strength: 5, isLinked: false, hasMovement: true, counter: 3 },
      },
    ]);

    spawnSoldier.execute(ctx, {
      tile: { kind: 'value', value: 99 },
      force: { kind: 'value', value: 3 },
      strength: { kind: 'value', value: 5 },
      movement: { kind: 'value', value: false },
    });
    expect(spawned).toHaveLength(1);

    const result = spawnSoldier.validateSemantic?.({
      values: { strength: { kind: 'value', value: 0 } },
      types: {},
      context: 'map',
    });
    expect(result?.errors?.[0]?.code).toBe('trigger.spawn_strength_min');
  });
});
