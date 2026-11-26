// 触发器级宏（组合宏）：定义校验、实例校验、展平语义、初始化接线。
import { describe, expect, it } from 'vitest';
import type {
  ComponentMacroDef,
  MacroDef,
  TriggerDocumentV4,
  TriggerMacroDef,
  TriggerMacroInstance,
} from '../src/trigger/index.js';
import {
  compileTrigger,
  deriveMacroHoles,
  expandTriggerEntries,
    validateDocumentV4,
  validateMacroDef,
  validateTriggerList,
  makeContext,
} from '../src/trigger/index.js';
import { initState } from '../src/index.js';
import { makeMap } from './helpers.js';

const hintMacro: ComponentMacroDef = {
  id: 'hint',
  schemaVersion: 1,
  version: 1,
  kind: 'component',
  family: 'effect',
  slots: [],
  body: {
    op: 'show_text',
    params: {
      text_id: { kind: 'literal', value: 'hint' },
      text: { kind: 'hole', name: 'text' },
      placement: { kind: 'literal', type: 'position', value: 2 },
    },
  },
  display: { label: '显示提示', template: [{ kind: 'param', key: 'text' }] },
};

const comboMacro: TriggerMacroDef = {
  id: 'combo',
  schemaVersion: 1,
  version: 1,
  kind: 'trigger',
  holeDefaults: { turn: 'int' },
  slots: [
    { name: 'extra', label: '额外效果', slotKind: 'effect', cardinality: 'list' },
  ],
  triggers: [
    {
      id: 'T1',
      priority: 7,
      once: true,
      when: { op: 'turn_start', params: { turn: { kind: 'hole', name: 'turn' } } },
      effects: [
        {
          op: 'show_text',
          params: {
            text_id: { kind: 'literal', value: 'combo_text' },
            text: { kind: 'hole', name: 'msg' },
            placement: { kind: 'literal', type: 'position', value: 2 },
          },
        },
        { kind: 'slotRef', name: 'extra' },
      ],
    },
  ],
  display: {
    label: '组合',
    when: [
      { kind: 'text', text: '回合 ' },
      { kind: 'param', key: 'turn' },
      { kind: 'text', text: ' 开始时' },
    ],
    then: [
      { kind: 'text', text: '显示 ' },
      { kind: 'param', key: 'msg' },
      { kind: 'slot', name: 'extra' },
    ],
  },
};

function instance(id = 'c1'): TriggerMacroInstance {
  return {
    kind: 'triggerMacro',
    id,
    macroId: 'combo',
    version: 1,
    params: {
      turn: { kind: 'literal', type: 'int', value: 1 },
      msg: { kind: 'literal', value: 'hello' },
    },
    slots: {
      extra: [{ op: 'end_game', params: { winning_team: { kind: 'literal', type: 'team', value: 1 } } }],
    },
  };
}

function codes(issues: { code: string }[]): string[] {
  return issues.map((issue) => issue.code);
}

describe('触发器宏定义校验', () => {
  it('合法组合零 issue', () => {
    expect(validateMacroDef(comboMacro)).toEqual([]);
  });

  it('hole 类型来自所有内部触发器的交集', () => {
    const holes = deriveMacroHoles(comboMacro);
    expect(holes.holes.find((hole) => hole.name === 'turn')?.types).toEqual(['int', 'Any<int>']);
    expect(holes.holes.find((hole) => hole.name === 'msg')?.types).toEqual(['string']);
  });

  it('局部 id 重复 / 含斜杠报错', () => {
    const bad: TriggerMacroDef = {
      ...comboMacro,
      triggers: [
        comboMacro.triggers[0],
        { ...comboMacro.triggers[0], id: 'T1' },
        { ...comboMacro.triggers[0], id: 'a/b' },
      ],
    };
    expect(codes(validateMacroDef(bad))).toContain('macro.trigger_duplicate');
    expect(codes(validateMacroDef(bad))).toContain('macro.trigger_id');
  });

  it('slot 未使用 / 未声明报错', () => {
    const unused: TriggerMacroDef = {
      ...comboMacro,
      slots: [...comboMacro.slots, { name: 'unused', slotKind: 'condition', cardinality: 'single' }],
    };
    expect(codes(validateMacroDef(unused))).toContain('macro.slot_usage');
  });

  it('slotKind 与使用位置不符报错', () => {
    const wrong: TriggerMacroDef = {
      ...comboMacro,
      slots: [{ name: 'extra', slotKind: 'condition', cardinality: 'single' }],
      triggers: [
        {
          ...comboMacro.triggers[0],
          effects: [{ kind: 'slotRef', name: 'extra' }],
        },
      ],
    };
    expect(codes(validateMacroDef(wrong))).toContain('macro.slot_kind');
  });

  it('展示模板引用未声明槽位报错', () => {
    const bad: TriggerMacroDef = {
      ...comboMacro,
      display: { ...comboMacro.display, then: [{ kind: 'slot', name: 'nope' }] },
    };
    expect(codes(validateMacroDef(bad))).toContain('macro.display_slot');
  });
});

describe('展开语义', () => {
  it('展平为普通触发器：id 前缀 / priority / slot 拼接', () => {
    const result = expandTriggerEntries([instance()], [comboMacro]);
    expect(result.issues).toEqual([]);
    expect(result.triggers).toHaveLength(1);
    const trigger = result.triggers[0];
    expect(trigger.id).toBe('c1/T1');
    expect(trigger.priority).toBe(7);
    expect(trigger.once).toBe(true);
    expect(trigger.effects[0]).toMatchObject({
      op: 'show_text',
      params: {
        text_id: { kind: 'literal', value: 'c1/combo_text' },
        text: { kind: 'literal', value: 'hello' },
      },
    });
    // slot 内容被平铺到效果列表
    expect(trigger.effects[1]).toMatchObject({ op: 'end_game' });
  });

  it('保留列表位置：普通触发器与组合按顺序展开', () => {
    const plain = {
      id: 'plain',
      when: { op: 'turn_start', params: { turn: { kind: 'literal' as const, type: 'int', value: 1 } } },
      effects: [] as never[],
    };
    const result = expandTriggerEntries([plain, instance(), plain], [comboMacro]);
    expect(result.triggers.map((trigger) => trigger.id)).toEqual(['plain', 'c1/T1', 'plain']);
  });

  it('两次实例化：文本 / 变量 id 各自带实例前缀', () => {
    const result = expandTriggerEntries([instance('a'), instance('b')], [comboMacro]);
    expect(result.triggers.map((trigger) => trigger.id)).toEqual(['a/T1', 'b/T1']);
    expect(result.triggers.map((trigger) => trigger.effects[0])).toMatchObject([
      { params: { text_id: { kind: 'literal', value: 'a/combo_text' } } },
      { params: { text_id: { kind: 'literal', value: 'b/combo_text' } } },
    ]);
  });

  it('trigger_fired 指向组合内局部 id 时改写为完整 id', () => {
    const macro: TriggerMacroDef = {
      ...comboMacro,
      triggers: [
        {
          ...comboMacro.triggers[0],
          effects: [
            {
              op: 'show_text',
              params: {
                text_id: { kind: 'literal', value: 'other' },
                text: { kind: 'literal', value: 'x' },
                placement: { kind: 'literal', type: 'position', value: 2 },
              },
            },
          ],
        },
        {
          id: 'T2',
          when: {
            op: 'trigger_fired',
            params: { trigger_id: { kind: 'literal', type: 'trigger', value: 'T1' } },
          },
          effects: [],
        },
      ],
    };
    const result = expandTriggerEntries([instance()], [macro]);
    expect(result.issues).toEqual([]);
    const t2 = result.triggers.find((trigger) => trigger.id === 'c1/T2');
    expect(t2?.when).toMatchObject({
      op: 'trigger_fired',
      params: { trigger_id: { kind: 'literal', value: 'c1/T1' } },
    });
  });

  it('嵌套组件宏：hole 传入后被组件宏展开', () => {
    const macro: TriggerMacroDef = {
      ...comboMacro,
      holeDefaults: {},
      slots: [],
      dependencies: [hintMacro],
      triggers: [
        {
          id: 'T1',
          when: { op: 'turn_start', params: { turn: { kind: 'literal', type: 'int', value: 1 } } },
          effects: [
            {
              kind: 'macro',
              macroId: 'hint',
              version: 1,
              params: { text: { kind: 'hole', name: 'msg' } },
            },
          ],
        },
      ],
      display: { label: '组合', when: [], then: [{ kind: 'param', key: 'msg' }] },
    };
    expect(validateMacroDef(macro)).toEqual([]);
    const result = expandTriggerEntries(
      [
        {
          ...instance(),
          slots: undefined,
          params: { msg: { kind: 'literal', value: 'nested' } },
        },
      ],
      [macro],
    );
    expect(result.triggers[0].effects[0]).toMatchObject({
      kind: 'macro',
      macroId: 'hint',
      params: { text: { kind: 'literal', value: 'nested' } },
    });
    const compiled = compileTrigger(result.triggers[0], { macros: [macro, hintMacro] });
    expect(compiled.effects[0]).toMatchObject({
      op: 'show_text',
      params: { text_id: { kind: 'literal', value: 'c1/T1/m1/hint' } },
    });
  });
});

describe('实例校验', () => {
  const ctx = makeContext({ context: 'map', macros: [comboMacro] });

  function doc(entries: TriggerDocumentV4['triggers']): TriggerDocumentV4 {
    return { trigger_schema_version: 5, triggers: entries, macros: [comboMacro] };
  }

  it('合法实例零 issue', () => {
    expect(validateDocumentV4(doc([instance()]), {})).toEqual([]);
  });

  it('缺组合宏 / 缺参数洞 / 缺 slot', () => {
    const missingMacro = validateDocumentV4({ trigger_schema_version: 5, triggers: [instance()] }, {});
    expect(codes(missingMacro)).toContain('trigger.instance.macro_missing');

    const missingParam = instance();
    delete missingParam.params.msg;
    expect(codes(validateTriggerList([missingParam], ctx))).toContain('trigger.instance.macro_param_missing');

    const missingSlot = instance();
    delete missingSlot.slots;
    expect(codes(validateTriggerList([missingSlot], ctx))).toContain('trigger.instance.macro_slot_missing');
  });

  it('参数里禁止 ref_value', () => {
    const bad = instance();
    bad.params.msg = {
      kind: 'value',
      node: { op: 'ref_value', params: { cid: { kind: 'literal', value: 'v1' } } },
    };
    expect(codes(validateTriggerList([bad], ctx))).toContain('trigger.instance.macro_ref_value');
  });

  it('组合实例 id 不能含斜杠', () => {
    expect(codes(validateTriggerList([instance('a/b')], ctx))).toContain('trigger.instance.macro_id');
  });

  it('含组合实例的地图必须是文档版本 5', () => {
    const legacy = validateDocumentV4(
      { trigger_schema_version: 4, triggers: [instance()], macros: [comboMacro] },
      {},
    );
    expect(codes(legacy)).toContain('trigger.instance.schema_version');
  });
});

describe('初始化接线', () => {
  it('组合地图在 initState 展平并可直接触发', () => {
    const map = makeMap();
    const { state, chain } = initState({
      map: {
        ...map,
        trigger_schema_version: 5,
        triggers: [instance()],
        macros: [comboMacro],
      },
      seatAssignments: [
        { seat: 1, playerId: 1, isAI: false },
        { seat: 2, playerId: null, isAI: true },
      ],
      seed: 'combo',
      timeSettings: { stepTime: 0, gameTime: 0, additionalTime: 0 },
      triggerMode: true,
      controlledSeat: 1,
      humanPlayerId: 1,
    });
    expect(state.triggerMode).toBe(true);
    expect(state.triggers.map((trigger) => trigger.id)).toEqual(['c1/T1']);
    expect(state.triggerRuntime?.firedCounts['c1/T1']).toBe(1);
    expect(chain).toContainEqual(
      expect.objectContaining({ kind: 'TRIGGER_TEXT_SHOW', textId: 'c1/combo_text', text: 'hello' }),
    );
  });

  it('缺少组合宏时初始化抛明确错误', () => {
    const map = makeMap();
    expect(() =>
      initState({
        map: { ...map, trigger_schema_version: 5, triggers: [instance()] },
        seatAssignments: [
          { seat: 1, playerId: 1, isAI: false },
          { seat: 2, playerId: null, isAI: true },
        ],
        seed: 'combo-missing',
        timeSettings: { stepTime: 0, gameTime: 0, additionalTime: 0 },
        triggerMode: true,
        controlledSeat: 1,
        humanPlayerId: 1,
      }),
    ).toThrow(/缺少组合宏/);
  });
});
