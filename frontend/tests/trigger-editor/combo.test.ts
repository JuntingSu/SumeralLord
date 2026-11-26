// 触发器组合：实例编辑模型与组合宏作者模型的双向序列化 / 校验 / 展开。
import { describe, expect, it } from 'vitest';
import type { TriggerMacroDef, TriggerMacroInstance } from '@dl/shared';
import {
  deriveMacroHoles,
  expandTriggerEntries,
  validateMacroDef,
} from '@dl/shared';
import {
  buildComboInstance,
  comboHoleParams,
  fromComboInstance,
  validateComboInstanceDoc,
} from '../../src/editor/trigger/editor/model/combo-instance';
import { createAllocator, type EditorComponentNode, type EditorDoc } from '../../src/editor/trigger/editor/model/types';
import {
  buildTriggerMacroDraft,
  type TriggerMacroDraft,
} from '../../src/editor/trigger/macro-editor/trigger-mode/session';

function component(
  uid: string,
  family: 'condition' | 'effect' | 'value',
  op: string,
  params: EditorComponentNode['params'] = {},
  slots: EditorComponentNode['slots'] = {},
  cid?: string,
): EditorComponentNode {
  return { kind: 'component', uid, family, op, params, slots, ...(cid ? { cid } : {}) };
}

const macro: TriggerMacroDef = {
  id: 'combo',
  schemaVersion: 1,
  version: 2,
  kind: 'trigger',
  holeDefaults: {},
  slots: [{ name: 'cond', label: '附加条件', slotKind: 'condition', cardinality: 'list' }],
  triggers: [
    {
      id: 'T1',
      once: true,
      when: {
        op: 'and',
        params: {},
        slots: {
          items: {
            op: 'turn_start',
            params: { turn: { kind: 'literal', type: 'int', value: 1 } },
          },
        },
      },
      effects: [
        {
          op: 'show_text',
          params: {
            text_id: { kind: 'literal', value: 'combo_text' },
            text: { kind: 'hole', name: 'msg' },
            placement: { kind: 'literal', type: 'position', value: 2 },
          },
        },
      ],
    },
  ],
  display: {
    label: '组合',
    when: [{ kind: 'text', text: '回合开始时' }],
    then: [
      { kind: 'text', text: '显示 ' },
      { kind: 'param', key: 'msg' },
    ],
  },
};

function instance(): TriggerMacroInstance {
  return {
    kind: 'triggerMacro',
    id: 'c1',
    macroId: 'combo',
    version: 2,
    params: { msg: { kind: 'literal', value: 'hi' } },
    slots: {
      cond: [
        {
          op: 'turn_start',
          params: { turn: { kind: 'literal', type: 'int', value: 1 } },
        },
      ],
    },
  };
}

describe('组合实例编辑模型', () => {
  it('实例 → doc → 实例 往返保持参数与插槽', () => {
    const ids = createAllocator();
    const doc = fromComboInstance(instance(), macro, ids, [macro]);
    const rebuilt = buildComboInstance(doc, 'c1', macro);
    expect(rebuilt).toEqual(instance());
  });

  it('洞参数推导与共享实现一致', () => {
    const params = comboHoleParams(macro);
    expect(params.map((param) => param.key)).toEqual(
      deriveMacroHoles(macro).holes.map((hole) => hole.name),
    );
  });

  it('缺洞 / 缺插槽时给出校验错误', () => {
    const ids = createAllocator();
    const doc = fromComboInstance(
      { ...instance(), params: {}, slots: {} },
      macro,
      ids,
      [macro],
    );
    const issues = validateComboInstanceDoc(doc, 'c1', macro, {
      triggerIds: ['c1'],
      textIds: [],
      varIds: [],
      macros: [macro],
      entries: [],
    });
    const codes = issues.map((issue) => issue.code);
    expect(codes).toContain('trigger.instance.macro_param_missing');
    expect(codes).toContain('trigger.instance.macro_slot_missing');
  });
});

describe('组合宏作者模型', () => {
  function draftDoc(): EditorDoc {
    return {
      condition: component(
        'c1',
        'condition',
        'and',
        {},
        { items: { kind: 'slotRef', name: 'cond' } },
      ),
      effects: [
        component('e1', 'effect', 'show_text', {
          text_id: { kind: 'literal', value: 'combo_text' },
          text: { kind: 'hole', name: 'msg' },
          placement: { kind: 'literal', type: 'position', value: 2 },
        }),
      ],
      free: [],
      values: [],
      macros: [],
      selection: { valueUid: null, valueTrail: [] },
    };
  }

  function draft(): TriggerMacroDraft {
    return {
      id: 'combo',
      version: 2,
      schemaVersion: 1,
      label: '组合',
      slots: [{ name: 'cond', label: '附加条件', slotKind: 'condition', cardinality: 'list' }],
      holeDefaults: {},
      when: [{ kind: 'text', text: '回合开始时，' }, { kind: 'slot', name: 'cond' }],
      then: [
        { kind: 'text', text: '显示 ' },
        { kind: 'param', key: 'msg' },
      ],
      triggers: [
        {
          uid: 'tb1',
          localId: 'T1',
          priority: 0,
          once: true,
          repeatable: false,
          delay: null,
          doc: draftDoc(),
        },
      ],
      activeUid: 'tb1',
      orphanHoles: ['msg'],
    };
  }

  it('作者草稿 → 宏定义 → 展开，编辑期与运行期一致', () => {
    const built = buildTriggerMacroDraft(draft(), []);
    expect(built.kind).toBe('trigger');
    expect(validateMacroDef(built)).toEqual([]);

    const expanded = expandTriggerEntries([instance()], [built]);
    expect(expanded.issues).toEqual([]);
    expect(expanded.triggers).toHaveLength(1);
    const trigger = expanded.triggers[0];
    expect(trigger.id).toBe('c1/T1');
    // slotRef 被实例提供的条件列表替换
    expect(trigger.when).toMatchObject({
      op: 'and',
      slots: { items: [{ op: 'turn_start' }] },
    });
    expect(JSON.stringify(trigger.effects[0])).toContain('c1/combo_text');
  });

  it('重复的内部触发器 id 在组装期报错', () => {
    const bad = draft();
    bad.triggers.push({ ...bad.triggers[0], uid: 'tb2' });
    expect(() => buildTriggerMacroDraft(bad, [])).toThrow(/重复/);
  });
});
