// 地图编辑器值组件模型：DSL ↔ 编辑器组件树往返。
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const ValueEditorModule = require('../../../frontend/src/editor/legacy/valueeditor.js') as {
  default?: unknown;
} & Record<string, unknown>;
const ValueEditor = (ValueEditorModule.default ?? ValueEditorModule) as {
  isComponent: (v: unknown) => boolean;
  depth: (v: unknown) => number;
  isList: (v: unknown) => boolean;
  canUse: (comp: unknown, kind: string, opts: Record<string, unknown>, data: unknown) => boolean;
  createDefault: (
    type: string,
    kind: string,
    opts: Record<string, unknown>,
    data: unknown,
  ) => unknown;
  assertListType: (comp: unknown, data: unknown) => string | null;
  assertFilterKey: (comp: unknown, data: unknown) => string | null;
  refToComponent: (v: unknown) => unknown;
  componentToRef: (v: unknown) => unknown;
  argToComponent: (v: unknown) => unknown;
  componentToArg: (v: unknown) => unknown;
};

describe('valueeditor 模型', () => {
  it('引用值往返', () => {
    const comp = ValueEditor.refToComponent({ ref: 'c1' });
    expect(comp).toEqual({ mode: 'condition', cid: 'c1' });
    expect(ValueEditor.componentToRef(comp)).toEqual({ ref: 'c1' });
  });

  it('当前/前态值带参数往返', () => {
    const dsl = {
      gamestate: 'gamestate.tiles.{tile}.terrain',
      args: { tile: { any: true } },
    };
    const comp = ValueEditor.refToComponent(dsl);
    expect(comp).toEqual({
      mode: 'state',
      path: 'gamestate.tiles.{tile}.terrain',
      args: { tile: { mode: 'any' } },
    });
    expect(ValueEditor.componentToRef(comp)).toEqual(dsl);

    const before = ValueEditor.refToComponent({
      gamestate: 'gamestate.turn',
      at: 'before',
    });
    expect(before).toEqual({ mode: 'before', path: 'gamestate.turn', args: undefined });
    expect(ValueEditor.componentToRef(before)).toEqual({
      gamestate: 'gamestate.turn',
      at: 'before',
    });
  });

  it('变量路径识别为变量组件', () => {
    const comp = ValueEditor.refToComponent({ gamestate: 'gamestate.vars.v1' });
    expect(comp).toEqual({ mode: 'variable', varId: 'v1' });
    expect(ValueEditor.componentToRef(comp)).toEqual({ gamestate: 'gamestate.vars.v1' });
  });

  it('列表值/嵌套列表往返并计算深度/列表性', () => {
    const dsl = {
      list: [
        0,
        { gamestate: 'gamestate.tiles.{tile}.index', args: { tile: { any: true } } },
        { list: [1, { ref: 'c2' }] },
      ],
    };
    const comp = ValueEditor.refToComponent(dsl);
    expect(ValueEditor.isList(comp)).toBe(true);
    expect(ValueEditor.depth(comp)).toBe(3);
    expect(ValueEditor.componentToRef(comp)).toEqual(dsl);
  });

  it('筛选列表可以放入标量路径参数，但不能放入标量预期值槽', () => {
    const data = {
      statePathDefs: () => [
        { template: 'gamestate.tiles.{tile}.terrain', kind: 'terrain', params: ['tile'] },
        { template: 'gamestate.tiles.{tile}.soldier.strength', kind: 'int', params: ['tile'] },
      ],
      stateKindOk: (stateKind: string, kind: string) => {
        if (kind === 'tile') return stateKind === 'int';
        if (kind === 'terrain') return stateKind === 'terrain' || stateKind === 'int';
        if (kind === 'int') return ['int', 'terrain', 'difficulty', 'seat', 'owner'].includes(stateKind);
        return false;
      },
      filterType: (kind: string) => (kind === 'tile' ? 'tile' : kind === 'intList' ? 'int' : null),
      isListKind: (kind: string) => kind === 'tileList' || kind === 'seatList' || kind === 'intList',
      conditionTypeOf: () => 'tile',
    };
    const filterOpts = { allowAny: true, allowList: true, allowed: null, depth: 0 };
    const expectedOpts = { allowAny: false, allowList: false, allowed: ['state', 'variable'], depth: 0 };
    expect(ValueEditor.canUse({ mode: 'list', items: [0, 1] }, 'tile', filterOpts, data)).toBe(true);
    expect(ValueEditor.canUse({ mode: 'condition', cid: 'c1' }, 'tile', filterOpts, data)).toBe(true);
    expect(ValueEditor.canUse({ mode: 'list', items: [0, 1] }, 'int', filterOpts, data)).toBe(false);
    expect(ValueEditor.canUse({ mode: 'list', items: [0] }, 'terrain', expectedOpts, data)).toBe(false);
  });

  it('路径参数往返（any/ref/state/list）', () => {
    const dsl = {
      gamestate: 'gamestate.tiles.{tile}.soldier.owner',
      args: {
        tile: { list: [0, { ref: 'c1' }, { gamestate: 'gamestate.turn' }] },
      },
    };
    const comp = ValueEditor.refToComponent(dsl);
    expect(ValueEditor.componentToRef(comp)).toEqual(dsl);
  });

  it('条件列表值往返、列表性与深度', () => {
    const dsl = {
      assert: {
        path: 'gamestate.tiles.{tile}.terrain',
        cmp: '=',
        value: 4,
        args: { tile: { any: true } },
      },
    };
    const comp = ValueEditor.refToComponent(dsl) as Record<string, unknown>;
    expect(comp).toEqual({
      mode: 'assert',
      path: 'gamestate.tiles.{tile}.terrain',
      cmp: '=',
      value: 4,
      valueRef: undefined,
      args: { tile: { mode: 'any' } },
    });
    expect(ValueEditor.isList(comp)).toBe(true);
    expect(ValueEditor.depth(comp)).toBe(2);
    expect(ValueEditor.componentToRef(comp)).toEqual(dsl);

    const withRef = {
      assert: {
        path: 'gamestate.tiles.{tile}.soldier.strength',
        cmp: '>',
        value_ref: 'gamestate.turn',
        args: { tile: { any: true } },
      },
    };
    expect(ValueEditor.componentToRef(ValueEditor.refToComponent(withRef))).toEqual(withRef);
  });

  it('条件列表值类型门禁：只能放入匹配的筛选槽', () => {
    const data = {
      statePathDefs: () => [
        { template: 'gamestate.tiles.{tile}.terrain', kind: 'terrain', params: ['tile'] },
        { template: 'gamestate.forces.{seat}.alive', kind: 'bool', params: ['seat'] },
        { template: 'gamestate.turn', kind: 'int', params: [] },
      ],
      stateKindOk: (stateKind: string, kind: string) => {
        if (kind === 'tile') return stateKind === 'int';
        if (kind === 'seat') return ['seat', 'owner', 'int'].includes(stateKind);
        return false;
      },
      filterType: (kind: string) =>
        kind === 'tile' || kind === 'tileList'
          ? 'tile'
          : kind === 'seat' || kind === 'seatList'
            ? 'seat'
            : null,
      isListKind: (kind: string) =>
        kind === 'tileList' || kind === 'seatList' || kind === 'intList',
      defaultArg: (kind: string) => (kind === 'seat' ? '1' : '0'),
      conditionTypeOf: () => null,
    };
    const tileAssert = {
      mode: 'assert',
      path: 'gamestate.tiles.{tile}.terrain',
      cmp: '=',
      value: 0,
      args: { tile: { mode: 'any' } },
    };
    const seatAssert = {
      mode: 'assert',
      path: 'gamestate.forces.{seat}.alive',
      cmp: '=',
      value: true,
      args: { seat: { mode: 'any' } },
    };
    const filterOpts = { allowAny: true, allowList: true, allowed: null, depth: 0 };

    expect(ValueEditor.assertListType(tileAssert, data)).toBe('tile');
    expect(ValueEditor.assertListType(seatAssert, data)).toBe('seat');
    expect(ValueEditor.canUse(tileAssert, 'tile', filterOpts, data)).toBe(true);
    expect(ValueEditor.canUse(tileAssert, 'seatList', filterOpts, data)).toBe(false);
    expect(ValueEditor.canUse(seatAssert, 'seatList', filterOpts, data)).toBe(true);

    // 没有动态参数的路径不能作为条件列表值
    const noParam = { mode: 'assert', path: 'gamestate.turn', cmp: '=', value: 1, args: {} };
    expect(ValueEditor.assertListType(noParam, data)).toBe(null);
    expect(ValueEditor.canUse(noParam, 'tile', filterOpts, data)).toBe(false);
  });

  it('createDefault 生成可用的条件列表值', () => {
    const data = {
      statePathDefs: () => [
        { template: 'gamestate.tiles.{tile}.terrain', kind: 'terrain', params: ['tile'] },
        { template: 'gamestate.forces.{seat}.alive', kind: 'bool', params: ['seat'] },
      ],
      stateKindOk: () => true,
      filterType: (kind: string) =>
        kind === 'tile' || kind === 'tileList'
          ? 'tile'
          : kind === 'seat' || kind === 'seatList'
            ? 'seat'
            : null,
      isListKind: () => false,
      defaultArg: (kind: string) => (kind === 'seat' ? '1' : '0'),
      conditionTypeOf: () => null,
    };
    const comp = ValueEditor.createDefault(
      'assert',
      'tile',
      { depth: 0, allowAny: true, allowList: true, allowed: null },
      data,
    ) as Record<string, unknown>;
    expect(comp.mode).toBe('assert');
    expect(comp.path).toBe('gamestate.tiles.{tile}.terrain');
    expect(ValueEditor.assertListType(comp, data)).toBe('tile');
    expect(ValueEditor.isList(comp)).toBe(true);
  });
});
