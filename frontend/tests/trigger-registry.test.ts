// P5.2/P5.3：编辑器 MapView、display 模板与级联裁剪。
import { describe, expect, it } from 'vitest';
import type { ComponentDef, MapFileData, TriggerDefV4, ValueDef } from '@dl/shared';
import { getComponent } from '@dl/shared';
import { buildEditorMapView } from '../src/editor/trigger/editor/model/map-view';
import { cascadeParamTypes, canFill } from '../src/editor/trigger/registry/cascade';
import { formatDisplay, formatLiteral } from '../src/editor/trigger/registry/display';
import { getWidget } from '../src/editor/trigger/registry/widgets';

function makeMap(): MapFileData {
  return {
    id: 'm',
    version: 1,
    title: '测试',
    description: '',
    author: 'a',
    timestamp: '2026-01-01 00:00:00.0',
    row: 2,
    column: 3,
    random_spawn: false,
    cylindrical_map: false,
    fog_mode: false,
    online_time_settings: { total_time: 0, round_time: 0, time_bonus: 0 },
    tags: [],
    player_num: 2,
    player_list: [
      { name: '红方', team: 1, computer: 255, seat: 1, flag: 1 },
      { name: '蓝方', team: 2, computer: 255, seat: 2, flag: 2 },
    ],
    battlefield: Array.from({ length: 6 }, () => [0, 128, 0] as [number, number, number]),
    trigger_schema_version: 4,
    triggers: [],
  } as MapFileData;
}

const draft: TriggerDefV4 = {
  id: 'draft',
  when: {
    op: 'turn_start',
    params: { turn: { kind: 'literal', type: 'int', value: 1 } },
  },
  effects: [
    {
      op: 'show_text',
      params: {
        text_id: { kind: 'literal', value: 'intro' },
        text: { kind: 'literal', value: '欢迎' },
        placement: { kind: 'literal', type: 'position', value: 2 },
      },
    },
    {
      op: 'declare',
      params: {
        var_id: { kind: 'literal', value: 'score' },
        init: { kind: 'literal', value: 0 },
      },
    },
  ],
  components: [{ cid: 'c1', node: { op: 'current_player', params: {} } }],
};

describe('编辑器 MapView', () => {
  it('合并草稿触发器与 id/cid', () => {
    const view = buildEditorMapView(makeMap(), draft);
    expect(view.triggers().map((option) => option.value)).toEqual(['draft']);
    expect(view.texts().map((option) => option.value)).toEqual(['intro']);
    expect(view.vars().map((option) => option.value)).toEqual(['score']);
    expect(view.valueCids().map((option) => option.value)).toEqual(['c1']);
    expect(view.seats().map((option) => option.value)).toEqual([1, 2]);
    expect(view.containsTile(5)).toBe(true);
    expect(view.containsTile(6)).toBe(false);
    expect(view.paths().some((option) => option.value === 'gamestate.turn')).toBe(true);
  });
});

describe('display 与控件注册表', () => {
  it('字面量格式化', () => {
    expect(formatLiteral('bool', true)).toBe('是');
    expect(formatLiteral('difficulty', 2)).toBe('普通');
    expect(formatLiteral('owner', null)).toBe('无');
    expect(formatLiteral('List<tile>', [0, 1])).toBe('0、1');
    expect(formatLiteral('Any<tile>', null)).toBe('无');
    expect(getWidget('tilePicker')?.control).toBe('picker');
    expect(getWidget('unknown')).toBeUndefined();
  });

  it('display 模板渲染', () => {
    const def = getComponent('effect', 'show_text');
    if (!def) throw new Error('missing show_text');
    const resolver = {
      param: (key: string) => (key === 'placement' ? '右上' : '欢迎'),
      list: () => '',
      patch: () => '',
      slot: () => '',
    };
    expect(formatDisplay(def.display, resolver)).toBe('在 右上 显示id为欢迎的文本欢迎');
    // 非首次出现：同 id 只显示引用，不再展示内容
    expect(formatDisplay(def.display, { ...resolver, firstUse: () => false })).toBe(
      '在 右上 显示id为欢迎的文本',
    );
  });

  it('相对坐标：句子模板与相对偏移格式化', () => {
    const def = getComponent('value', 'relative_tile');
    if (!def) throw new Error('missing relative_tile');
    const text = formatDisplay(def.display, {
      param: (key) => (key === 'anchor' ? '12' : formatLiteral('relativeTile', { q: 1, r: -1 })),
      list: () => '',
      patch: () => '',
      slot: () => '',
    });
    expect(text).toBe('相对12Δ+1, -1的地块');
    expect(def.display.label).toBe('相对坐标');
  });
});

describe('级联裁剪', () => {
  it('current_player 只能进入 seat/int/owner 槽位', () => {
    const def = getComponent('value', 'current_player');
    if (!def) throw new Error('missing current_player');
    expect(canFill(def, ['int'])).toBe(true);
    expect(canFill(def, ['owner'])).toBe(true);
    expect(canFill(def, ['tile'])).toBe(false);
  });

  it('多类型参数按输出裁剪', () => {
    const def: ValueDef = {
      op: 'pick',
      family: 'value',
      allowedIn: ['map'],
      params: [
        {
          key: 'x',
          type: { kind: 'static', accepted: ['int', 'tile'], defaultType: 'int' },
        },
      ],
      provides: { value: { kind: 'param', key: 'x' } },
      display: { label: 'pick', template: [] },
      resolve: () => ({ ok: false }),
    };
    expect(cascadeParamTypes(def, ['tile']).x).toEqual(['tile']);
    expect(cascadeParamTypes(def, ['owner']).x).toEqual([]);
    expect(canFill(def, ['tile'])).toBe(true);
    expect(canFill(def, ['owner'])).toBe(false);
  });

  it('state_value 依赖 pathTypes；list_value 可升格进标量槽', () => {
    const stateValue = getComponent('value', 'state_value');
    if (!stateValue) throw new Error('missing state_value');
    // 输出类型由所选路径决定：绑定阶段按路径表可能出现的类型取并集。
    expect(canFill(stateValue, ['int'])).toBe(true);
    expect(canFill(stateValue, ['string'])).toBe(true);
    expect(canFill(stateValue, ['relativeTile'])).toBe(false);

    const listValue = getComponent('value', 'list_value');
    if (!listValue) throw new Error('missing list_value');
    expect(canFill(listValue, ['int'])).toBe(true);
  });

  it('effect 组件不受类型槽限制', () => {
    const def: ComponentDef | undefined = getComponent('effect', 'show_text');
    if (!def) throw new Error('missing show_text');
    expect(canFill(def, ['tile'])).toBe(true);
  });
});
