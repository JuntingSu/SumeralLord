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

const stubMap = {
  geometry: () => ({ rows: 4, columns: 5, cylindrical: false }),
} as unknown as MapView;

function makeNode(params: Record<string, EditorParam> = {}): EditorNode {
  return { kind: 'component', uid: 'u1', family: 'value', op: 'relative_tile', params, slots: {} };
}

/** 同节点 anchor 参数（字面量地块）。 */
function anchorParams(anchor: number): Record<string, EditorParam> {
  return { anchor: { kind: 'literal', type: 'tile', value: anchor } };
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
    pickers: { ...pickers },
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

  it('地块只有地图上下文提供棋盘拾取；地形/宏由参数槽直接输入编号', () => {
    const mapIds = resolvePickers(makeEnv({ context: 'map', typeId: 'tile' })).map((picker) => picker.id);
    expect(mapIds).toEqual(['builtin.tile']);
    expect(resolvePickers(makeEnv({ context: 'terrain', typeId: 'tile' }))).toEqual([]);
    expect(resolvePickers(makeEnv({ context: 'macro', typeId: 'tile' }))).toEqual([]);
  });

  it('列表槽位按 list 能力裁剪：数值输入与地图点击只产标量', () => {
    const ids = resolvePickers(
      makeEnv({ typeId: 'List<relativeTile>', mapView: stubMap, params: anchorParams(0) }),
    ).map((picker) => picker.id);
    expect(ids).toEqual(['builtin.relativeTile.board']);
  });

  it('地图上下文 + 静态锚点时多出「地图点击」候选', () => {
    const ids = resolvePickers(makeEnv({ mapView: stubMap, params: anchorParams(0) })).map(
      (picker) => picker.id,
    );
    expect(ids).toEqual([
      'builtin.relativeTile.map',
      'builtin.relativeTile.board',
      'builtin.relativeTile.offset',
    ]);
    // 锚点不是字面量时无法反推，退回两种输入方式
    const dynamic = resolvePickers(
      makeEnv({ mapView: stubMap, params: { anchor: { kind: 'value', node: makeNode() } } }),
    ).map((picker) => picker.id);
    expect(dynamic).toEqual(['builtin.relativeTile.board', 'builtin.relativeTile.offset']);
  });

  it('地图点击把绝对地块反推为相对锚点的最小偏移', async () => {
    const env = makeEnv({
      mapView: stubMap,
      params: anchorParams(0),
    });
    env.pickers.pickTile = async () => 1;
    const picker = resolvePickers(env).find((entry) => entry.id === 'builtin.relativeTile.map');
    expect(await picker?.run?.(env)).toEqual({ q: 1, r: 0 });

    // (row2,col0) 相对 (row0,col0)：q = 0 - 1 = -1
    env.pickers.pickTile = async () => 10;
    expect(await picker?.run?.(env)).toEqual({ q: -1, r: 2 });
  });

  it('没有专用 picker 时返回空，由调用方退回通用控件', () => {
    expect(resolvePickers(makeEnv({ typeId: 'int' }))).toEqual([]);
    expect(resolvePickers(makeEnv({ typeId: 'List<int>' }))).toEqual([]);
  });

  it('string 参数在三个上下文都有文本编辑器；List<string> 与 textId 不匹配', () => {
    for (const context of ['map', 'terrain', 'macro'] as const) {
      expect(resolvePickers(makeEnv({ context, typeId: 'string' })).map((picker) => picker.id)).toEqual([
        'builtin.textTemplate',
      ]);
    }
    expect(resolvePickers(makeEnv({ typeId: 'List<string>' }))).toEqual([]);
    expect(resolvePickers(makeEnv({ typeId: 'textId' }))).toEqual([]);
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
