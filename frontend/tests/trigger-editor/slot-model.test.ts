// 参数槽模型：类型/控件推导、枚举来源、文本格式化与解析、上下文默认值。
import { describe, expect, it } from 'vitest';
import type { MapView, ParamDef } from '@dl/shared';
import type { EditorNode, EditorParam } from '../../src/editor/trigger/editor/model/types';
import { emptyDoc } from '../../src/editor/trigger/editor/model/types';
import {
  buildSlotModel,
  formatSlotValue,
  isOpenDomain,
  parseOffsetText,
  parseSlotText,
  slotDefaultValue,
  slotOptions,
  type SlotModel,
} from '../../src/editor/trigger/editor/ui/slot/model';

function makeNode(params: Record<string, EditorParam> = {}, cid?: string): EditorNode {
  return {
    kind: 'component',
    uid: 'u1',
    family: 'effect',
    op: 'spawn_soldier',
    params,
    slots: {},
    ...(cid ? { cid } : {}),
  };
}

function makeParam(accepted: string[], extra: Partial<ParamDef> = {}): ParamDef {
  return { key: 'x', type: { kind: 'static', accepted }, ...extra };
}

function slotOf(
  accepted: string[],
  options: {
    value?: EditorParam;
    param?: Partial<ParamDef>;
    mapView?: MapView | null;
    context?: SlotModel['context'];
    node?: EditorNode;
  } = {},
): SlotModel {
  return buildSlotModel({
    node: options.node ?? makeNode(),
    param: { ...makeParam(accepted), ...options.param },
    path: 'x',
    value: options.value,
    accepted,
    context: options.context ?? 'map',
    doc: emptyDoc(),
    mapView: options.mapView ?? null,
    disabled: false,
  });
}

const seatMap = {
  seats: () => [
    { value: 1, label: 'P1 红方' },
    { value: 2, label: 'P2 蓝方' },
  ],
} as unknown as MapView;

describe('buildSlotModel', () => {
  it('按类型 widget 推出控件类别', () => {
    expect(slotOf(['int'])).toMatchObject({ typeId: 'int', widget: 'number', control: 'number' });
    expect(slotOf(['phase'])).toMatchObject({ widget: 'select', control: 'select' });
    expect(slotOf(['bool'])).toMatchObject({ widget: 'toggle', control: 'toggle' });
    expect(slotOf(['tile'])).toMatchObject({ widget: 'tilePicker', control: 'picker' });
    expect(slotOf(['relativeTile'])).toMatchObject({ widget: 'relativeTilePicker', control: 'picker' });
    expect(slotOf(['string'])).toMatchObject({ widget: 'text', control: 'text' });
  });

  it('List<T> 走列表控件，元素类型由参数声明回落', () => {
    const slot = slotOf(['List<tile>']);
    expect(slot).toMatchObject({ typeId: 'List<tile>', control: 'list', listable: true });
    expect(slot.typeLabel).toBe('地块列表');
  });

  it('字面量自带类型优先，参数 widget 可覆盖', () => {
    const value: EditorParam = { kind: 'literal', type: 'owner', value: null };
    expect(slotOf(['owner', 'seat'], { value }).typeId).toBe('owner');
    expect(slotOf(['string'], { param: { widget: 'varText' } }).control).toBe('text');
  });
});

describe('slotOptions', () => {
  it('静态枚举直接给出选项', () => {
    expect(slotOptions(slotOf(['phase']))?.map((entry) => entry.value)).toEqual([
      'PREPARE',
      'ACTION',
      'ADD_POINT',
      'END',
    ]);
  });

  it('声明域的枚举从地图取；无地图返回 null', () => {
    expect(slotOptions(slotOf(['seat'], { mapView: seatMap }))?.map((entry) => entry.value)).toEqual([1, 2]);
    expect(slotOptions(slotOf(['seat']))).toBeNull();
    expect(slotOptions(slotOf(['seat'], { context: 'terrain' }))).toBeNull();
  });

  it('状态路径无地图时回退到静态表', () => {
    const options = slotOptions(slotOf(['statePath']));
    expect(options?.some((entry) => entry.value === 'gamestate.turn')).toBe(true);
  });

  it('地块按地图规模决定是否给下拉：小图给，大图退回文本', () => {
    const smallMap = {
      geometry: () => ({ rows: 2, columns: 3, cylindrical: false }),
      tiles: () => Array.from({ length: 6 }, (_, index) => ({ value: index, label: `#${index}` })),
    } as unknown as MapView;
    expect(slotOptions(slotOf(['tile'], { mapView: smallMap }))).toHaveLength(6);

    const bigMap = {
      geometry: () => ({ rows: 40, columns: 40, cylindrical: false }),
      tiles: () => {
        throw new Error('大图不应物化地块选项');
      },
    } as unknown as MapView;
    expect(slotOptions(slotOf(['tile'], { mapView: bigMap }))).toBeNull();
  });

  it('值引用从文档 cid 取，不依赖地图', () => {
    const node = makeNode({}, 'c1');
    const slot = buildSlotModel({
      node: makeNode(),
      param: makeParam(['valueCid']),
      path: 'x',
      value: undefined,
      accepted: ['valueCid'],
      context: 'terrain',
      doc: { ...emptyDoc(), values: [node] },
      mapView: null,
      disabled: false,
    });
    expect(slotOptions(slot)?.map((entry) => entry.value)).toEqual(['c1']);
  });
});

describe('文本格式化与解析', () => {
  it('偏移文本容错解析', () => {
    expect(parseOffsetText('1,-1')).toEqual({ q: 1, r: -1 });
    expect(parseOffsetText('+1, -1')).toEqual({ q: 1, r: -1 });
    expect(parseOffsetText('Δ+1, -1')).toEqual({ q: 1, r: -1 });
    expect(parseOffsetText('1 -1')).toEqual({ q: 1, r: -1 });
    expect(parseOffsetText('x')).toBeUndefined();
    expect(parseOffsetText('1')).toBeUndefined();
  });

  it('按类型解析字面量；非法输入返回 undefined', () => {
    const offset = slotOf(['relativeTile']);
    expect(parseSlotText(offset, 'Δ0, 0')).toEqual({ q: 0, r: 0 });
    expect(parseSlotText(offset, '坏值')).toBeUndefined();

    const int = slotOf(['int']);
    expect(parseSlotText(int, '12')).toBe(12);
    expect(parseSlotText(int, '')).toBeUndefined();
    expect(parseSlotText(int, 'abc')).toBeUndefined();

    const phase = slotOf(['phase']);
    expect(parseSlotText(phase, '行动')).toBe('ACTION');
    expect(parseSlotText(phase, 'ACTION')).toBe('ACTION');
    expect(parseSlotText(phase, '不存在')).toBeUndefined();

    const owner = slotOf(['owner']);
    expect(parseSlotText(owner, '无')).toBeNull();
    expect(parseSlotText(owner, '')).toBeNull();

    const bool = slotOf(['bool']);
    expect(parseSlotText(bool, '是')).toBe(true);
    expect(parseSlotText(bool, 'false')).toBe(false);

    const text = slotOf(['string']);
    expect(parseSlotText(text, '  hi ')).toBe('  hi ');
  });

  it('展示文本复用字面量格式化', () => {
    expect(formatSlotValue(slotOf(['relativeTile']), { q: 1, r: -1 })).toBe('Δ+1, -1');
    expect(formatSlotValue(slotOf(['phase']), 'ACTION')).toBe('行动');
    expect(formatSlotValue(slotOf(['owner']), null)).toBe('无');
  });
});

describe('slotDefaultValue', () => {
  it('有地图时取首个域值，无地图时回落到类型默认', () => {
    expect(slotDefaultValue('seat', 'map', seatMap)).toBe(1);
    expect(slotDefaultValue('seat', 'terrain', null)).toBe(0);
    expect(slotDefaultValue('tile', 'terrain', null)).toBe(0);
    expect(slotDefaultValue('bool', 'map', null)).toBe(false);
  });
});

describe('通配值放行', () => {
  function conditionSlot(param: ParamDef, family: 'condition' | 'effect' = 'condition'): SlotModel {
    const node: EditorNode = {
      kind: 'component',
      uid: 'u2',
      family,
      op: 'turn_start',
      params: {},
      slots: {},
    };
    return buildSlotModel({
      node,
      param,
      path: param.key,
      value: undefined,
      accepted: param.type.kind === 'static' ? param.type.accepted : [],
      context: 'map',
      doc: emptyDoc(),
      mapView: null,
      disabled: false,
    });
  }

  it('条件节点的标量参数允许 any_value', () => {
    expect(conditionSlot({ key: 'x', type: { kind: 'static', accepted: ['seat'] } }).allowAny).toBe(true);
  });

  it('非条件节点 / 列表类型 / 结构参数不允许', () => {
    expect(conditionSlot({ key: 'x', type: { kind: 'static', accepted: ['seat'] } }, 'effect').allowAny).toBe(false);
    expect(conditionSlot({ key: 'x', type: { kind: 'static', accepted: ['List<seat>'] } }).allowAny).toBe(false);
    expect(
      conditionSlot({ key: 'x', type: { kind: 'static', accepted: ['seat'] }, listable: false }).allowAny,
    ).toBe(false);
  });
});

describe('域策略', () => {
  it('existingOrNew / new / unrestricted 允许域外新值；existing / inherit 只列已有值', () => {
    expect(isOpenDomain('existingOrNew')).toBe(true);
    expect(isOpenDomain('new')).toBe(true);
    expect(isOpenDomain('unrestricted')).toBe(true);
    expect(isOpenDomain('existing')).toBe(false);
    expect(isOpenDomain('inherit')).toBe(false);
    expect(isOpenDomain(undefined)).toBe(false);
  });
});
