// 地图编辑器值组件模型：DSL ↔ 编辑器组件树往返。
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const ValueEditor = require('../../../mapeditor/js/valueeditor.js') as {
  isComponent: (v: unknown) => boolean;
  depth: (v: unknown) => number;
  isList: (v: unknown) => boolean;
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
});
