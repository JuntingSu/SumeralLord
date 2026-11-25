// picker 注册表：产出类型 / 列表能力 / 适用范围 / 页面元素值驱动的候选筛选。
import { describe, expect, it } from 'vitest';
import type { MapView, ParamDef } from '@dl/shared';
import type { EditorNode, EditorParam } from '../../src/editor/trigger/editor/model/types';
import { emptyDoc } from '../../src/editor/trigger/editor/model/types';
import type { PickerHost } from '../../src/editor/trigger/editor/model/profile';
import {
  nodeParamOf,
  registerPicker,
  resolvePickers,
  type PickerEnv,
} from '../../src/editor/trigger/editor/pickers/registry';
import '../../src/editor/trigger/editor/pickers/builtin-inputs';

const pickers: PickerHost = {
  pickTile: async () => null,
  pickRelativeTile: async () => null,
  pickSeatOrder: async () => null,
  pickPosition: async () => null,
  pickTextId: async () => null,
  pickVarId: async () => null,
  pickTriggerId: async () => null,
  pickValue: async () => null,
};

const stubMap = {} as unknown as MapView;

function makeNode(params: Record<string, EditorParam> = {}): EditorNode {
  return { kind: 'component', uid: 'u1', family: 'value', op: 'relative_tile', params, slots: {} };
}

function makeEnv(options: {
  context?: PickerEnv['context'];
  typeId?: string;
  paramKey?: string;
  path?: string;
  params?: Record<string, EditorParam>;
  mapView?: MapView | null;
} = {}): PickerEnv {
  const node = makeNode(options.params);
  const paramKey = options.paramKey ?? 'dqr';
  const path = options.path ?? paramKey;
  const param: ParamDef = { key: paramKey, type: { kind: 'static', accepted: ['relativeTile'] } };
  return {
    context: options.context ?? 'map',
    family: 'value',
    op: 'relative_tile',
    paramKey,
    paramPath: path,
    param,
    typeId: options.typeId ?? 'relativeTile',
    accepted: ['relativeTile'],
    node,
    doc: emptyDoc(),
    mapView: options.mapView ?? null,
    pickers,
    readParam: (key) => nodeParamOf(node, path, key),
    literalOf: (key) => {
      const found = nodeParamOf(node, path, key);
      return found?.kind === 'literal' ? found.value : undefined;
    },
  };
}

describe('resolvePickers', () => {
  it('relativeTile 在任意上下文都有棋盘与数值两种输入', () => {
    for (const context of ['map', 'terrain', 'macro'] as const) {
      const ids = resolvePickers(makeEnv({ context })).map((picker) => picker.id);
      expect(ids).toEqual(['builtin.relativeTile.board', 'builtin.relativeTile.offset']);
    }
  });

  it('地块在地图里用棋盘拾取，地形/宏里用编号输入', () => {
    const mapIds = resolvePickers(makeEnv({ context: 'map', typeId: 'tile' })).map((picker) => picker.id);
    expect(mapIds).toEqual(['builtin.tile']);
    const terrainIds = resolvePickers(makeEnv({ context: 'terrain', typeId: 'tile' })).map(
      (picker) => picker.id,
    );
    expect(terrainIds).toEqual(['builtin.tile.number']);
    const macroIds = resolvePickers(makeEnv({ context: 'macro', typeId: 'tile' })).map(
      (picker) => picker.id,
    );
    expect(macroIds).toEqual(['builtin.tile.number']);
  });

  it('列表槽位按 list 能力裁剪：数值输入只产标量', () => {
    const ids = resolvePickers(makeEnv({ typeId: 'List<relativeTile>' })).map((picker) => picker.id);
    expect(ids).toEqual(['builtin.relativeTile.board']);
  });

  it('没有专用 picker 时返回空，由调用方退回通用控件', () => {
    expect(resolvePickers(makeEnv({ typeId: 'int' }))).toEqual([]);
    expect(resolvePickers(makeEnv({ typeId: 'List<int>' }))).toEqual([]);
  });

  it('available 依赖页面元素值：无地图时隐藏', () => {
    registerPicker({
      id: 'test.mapOnly',
      label: '仅地图',
      produces: ['phase'],
      list: 'never',
      scopes: 'any',
      available: (env) => env.mapView !== null,
      async run() {
        return null;
      },
    });
    expect(resolvePickers(makeEnv({ typeId: 'phase', mapView: null }))).toEqual([]);
    expect(
      resolvePickers(makeEnv({ typeId: 'phase', mapView: stubMap })).map((picker) => picker.id),
    ).toEqual(['test.mapOnly']);
  });
});

describe('页面元素值', () => {
  it('literalOf 读取同节点兄弟参数（含 patch 分组）', () => {
    const params: Record<string, EditorParam> = {
      anchor: { kind: 'literal', type: 'tile', value: 12 },
      dqr: { kind: 'literal', type: 'relativeTile', value: { q: 1, r: 0 } },
      patch: { kind: 'patch', fields: { anchor: { kind: 'literal', type: 'tile', value: 7 } } },
    };
    const node = makeNode(params);
    const env = makeEnv({ params, path: 'patch.someField' });
    expect(env.readParam('anchor')).toEqual({ kind: 'literal', type: 'tile', value: 7 });
    expect(env.literalOf('anchor')).toBe(7);
    expect(node.params.anchor).toEqual({ kind: 'literal', type: 'tile', value: 12 });
  });

  it('非字面量参数没有静态值', () => {
    const params: Record<string, EditorParam> = {
      anchor: { kind: 'value', node: makeNode() },
    };
    const env = makeEnv({ params });
    expect(env.literalOf('anchor')).toBeUndefined();
  });
});
