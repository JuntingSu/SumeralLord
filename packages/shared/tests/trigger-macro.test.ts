// P6 宏内核：hole/slot 校验、component/fragment 展开、编译与运行时接线。
import { describe, expect, it } from 'vitest';
import type { MacroDef, MacroInstance, TriggerDefV4 } from '../src/index.js';
import {
  compileTrigger,
  deriveMacroHoles,
  expandComponentNode,
  expandFragmentInstance,
  initState,
  macroIndex,
  validateMacroDef,
} from '../src/index.js';
import { makeMap } from './helpers.js';

const hint: MacroDef = {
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
  display: {
    label: '显示提示',
    template: [
      { kind: 'text', text: '显示提示：' },
      { kind: 'param', key: 'text' },
    ],
  },
};

const guard: MacroDef = {
  id: 'guard',
  schemaVersion: 1,
  version: 1,
  kind: 'fragment',
  family: 'effect',
  slots: [
    { name: 'cond', slotKind: 'condition', cardinality: 'single' },
    { name: 'body', slotKind: 'effect', cardinality: 'list' },
  ],
  body: [
    {
      op: 'if',
      params: { test: { kind: 'slotRef', name: 'cond' } },
      slots: { then: { kind: 'slotRef', name: 'body' } },
    },
  ],
  display: {
    label: 'guard',
    template: [
      { kind: 'text', text: '如果 ' },
      { kind: 'slot', name: 'cond' },
      { kind: 'text', text: '，则 ' },
      { kind: 'slot', name: 'body' },
    ],
  },
};

function hintInstance(text: string): MacroInstance {
  return {
    kind: 'macro',
    macroId: 'hint',
    version: 1,
    params: { text: { kind: 'literal', value: text } },
  };
}

describe('宏校验', () => {
  it('hole 类型推导与合法宏', () => {
    expect(validateMacroDef(hint)).toEqual([]);
    expect(deriveMacroHoles(hint).holes).toEqual([{ name: 'text', types: ['string'] }]);
    expect(validateMacroDef(guard)).toEqual([]);
  });

  it('slot 未使用 / hole 交集为空', () => {
    const badSlot: MacroDef = { ...guard, slots: [...guard.slots, { name: 'extra', slotKind: 'effect', cardinality: 'single', optional: true }] };
    expect(validateMacroDef(badSlot).some((issue) => issue.code === 'macro.slot_usage')).toBe(true);

    const conflict: MacroDef = {
      ...hint,
      id: 'conflict',
      body: {
        op: 'show_text',
        params: {
          text_id: { kind: 'hole', name: 'x' },
          text: { kind: 'literal', value: 'x' },
          placement: { kind: 'hole', name: 'x' },
        },
      },
    };
    expect(deriveMacroHoles(conflict).issues.some((issue) => issue.code === 'macro.hole_empty')).toBe(true);
  });
});

describe('宏展开', () => {
  it('component：hole 替换', () => {
    const expanded = expandComponentNode(hintInstance('hello'), {
      macros: new Map([['hint@1', hint]]),
      nextCid: () => 'm1',
    });
    expect(expanded).toMatchObject({
      op: 'show_text',
      params: {
        text: { kind: 'literal', value: 'hello' },
        text_id: { kind: 'literal', value: 'hint' },
      },
    });
  });

  it('fragment：slotRef 替换为实例子树', () => {
    const instance: MacroInstance = {
      kind: 'macro',
      macroId: 'guard',
      version: 1,
      params: {},
      slots: {
        cond: { op: 'turn_start', params: { turn: { kind: 'literal', type: 'int', value: 1 } } },
        body: [
          {
            op: 'show_text',
            params: {
              text_id: { kind: 'literal', value: 'inside' },
              text: { kind: 'literal', value: 'in' },
              placement: { kind: 'literal', type: 'position', value: 2 },
            },
          },
        ],
      },
    };
    const expanded = expandFragmentInstance(instance, {
      macros: new Map([['guard@1', guard]]),
      nextCid: () => 'm1',
    });
    expect(expanded).toHaveLength(1);
    expect(expanded[0].op).toBe('if');
    expect(expanded[0].params.test.kind).toBe('value');
    expect(Array.isArray(expanded[0].slots?.then)).toBe(true);
  });

  it('compileTrigger 展开宏实例', () => {
    const trigger: TriggerDefV4 = {
      id: 't',
      when: { op: 'turn_start', params: { turn: { kind: 'literal', type: 'int', value: 1 } } },
      effects: [hintInstance('compiled')],
    };
    const compiled = compileTrigger(trigger, { macros: [hint] });
    expect(compiled.effects[0]).toMatchObject({
      op: 'show_text',
      params: { text: { kind: 'literal', value: 'compiled' } },
    });
  });
});

describe('宏运行时', () => {
  it('含宏地图开局即可显示文本', () => {    const map = makeMap();
    const triggerMap = {
      ...map,
      trigger_schema_version: 4 as const,
      triggers: [
        {
          id: 'opening',
          when: {
            op: 'turn_start',
            params: { turn: { kind: 'literal' as const, type: 'int', value: 1 } },
          },
          effects: [hintInstance('hello')],
        },
      ],
      macros: [hint],
    };
    const { state, chain } = initState({
      map: triggerMap,
      seatAssignments: [
        { seat: 1, playerId: 1, isAI: false },
        { seat: 2, playerId: null, isAI: true },
      ],
      seed: 'macro',
      timeSettings: { stepTime: 0, gameTime: 0, additionalTime: 0 },
      triggerMode: true,
      controlledSeat: 1,
      humanPlayerId: 1,
    });
    expect(state.triggerRuntime?.firedCounts.opening).toBe(1);
    expect(chain).toContainEqual({
      level: 5,
      kind: 'TRIGGER_TEXT_SHOW',
      // 组件宏里的字面量 text_id 会被实例命名空间前缀（<触发器 id>/<宏实例序号>/）
      textId: 'opening/m1/hint',
      text: 'hello',
      placement: { kind: 'screen', position: 'top-right' },
    });
  });

  it('CP2：地图内嵌宏按 id@version 展开并按 pin 版本执行', () => {
    const trigger: TriggerDefV4 = {
      id: 'cp2_macro',
      when: {
        op: 'turn_start',
        params: { turn: { kind: 'literal', type: 'int', value: 1 } },
      },
      effects: [
        {
          kind: 'macro',
          macroId: 'cp2_spawn_at',
          version: 1,
          params: { target: { kind: 'literal', type: 'tile', value: 5 } },
        },
      ],
    };
    const macros = [spawnAtMacro(1, 3), spawnAtMacro(2, 5)];

    const compiled = compileTrigger(trigger, { macros });
    expect(JSON.stringify(compiled.source)).not.toContain('"kind":"macro"');
    expect(compiled.effects[0]).toMatchObject({ op: 'spawn_soldier' });

    const map = makeMap();
    const { state, chain } = initState({
      map: { ...map, trigger_schema_version: 4 as const, triggers: [trigger], macros },
      seatAssignments: [
        { seat: 1, playerId: 1, isAI: false },
        { seat: 2, playerId: null, isAI: true },
      ],
      seed: 'macro-pin',
      timeSettings: { stepTime: 0, gameTime: 0, additionalTime: 0 },
      triggerMode: true,
      controlledSeat: 1,
      humanPlayerId: 1,
    });
    expect(chain).toContainEqual({ level: 5, kind: 'TRIGGER_FIRE', triggerId: 'cp2_macro' });
    expect(state.tiles[5].soldier).toMatchObject({ owner: 1, strength: 3 });
  });

  it('CP2 负向：缺少内嵌宏时编译报缺宏，不静默跳过', () => {
    const trigger: TriggerDefV4 = {
      id: 'cp2_missing',
      when: {
        op: 'turn_start',
        params: { turn: { kind: 'literal', type: 'int', value: 1 } },
      },
      effects: [
        {
          kind: 'macro',
          macroId: 'cp2_spawn_at',
          version: 1,
          params: { target: { kind: 'literal', type: 'tile', value: 5 } },
        },
      ],
    };
    expect(() => compileTrigger(trigger, { macros: [] })).toThrow(/缺少宏：cp2_spawn_at@1/);

    const map = makeMap();
    expect(() =>
      initState({
        map: { ...map, trigger_schema_version: 4 as const, triggers: [trigger], macros: [] },
        seatAssignments: [
          { seat: 1, playerId: 1, isAI: false },
          { seat: 2, playerId: null, isAI: true },
        ],
        seed: 'macro-missing',
        timeSettings: { stepTime: 0, gameTime: 0, additionalTime: 0 },
        triggerMode: true,
        controlledSeat: 1,
        humanPlayerId: 1,
      }),
    ).toThrow(/缺少宏/);
  });
});

function spawnAtMacro(version: number, strength: number): MacroDef {
  return {
    id: 'cp2_spawn_at',
    schemaVersion: 1,
    version,
    kind: 'component',
    family: 'effect',
    slots: [],
    body: {
      op: 'spawn_soldier',
      params: {
        tile: { kind: 'hole', name: 'target' },
        force: { kind: 'literal', value: 1 },
        strength: { kind: 'literal', value: strength },
        movement: { kind: 'literal', value: false },
      },
    },
    display: {
      label: '在目标生成兵',
      template: [{ kind: 'text', text: '在目标生成兵' }],
    },
  };
}

describe('宏 patch / args', () => {
  const patchMacro: MacroDef = {
    id: 'weaken',
    schemaVersion: 1,
    version: 1,
    kind: 'component',
    family: 'effect',
    slots: [],
    body: {
      op: 'update_soldier',
      params: {
        tile: { kind: 'literal', type: 'tile', value: 3 },
        patch: {
          kind: 'patch',
          fields: {
            strength: { kind: 'hole', name: 's' },
          },
        },
      },
    },
    display: {
      label: '削弱守军',
      template: [
        { kind: 'text', text: '把守军兵力改为 ' },
        { kind: 'param', key: 's' },
      ],
    },
  };

  it('patch 字段上的 hole 参与类型推导并可展开', () => {
    expect(validateMacroDef(patchMacro)).toEqual([]);
    expect(deriveMacroHoles(patchMacro).holes).toEqual([{ name: 's', types: ['int'] }]);

    const instance: MacroInstance = {
      kind: 'macro',
      macroId: 'weaken',
      version: 1,
      params: { s: { kind: 'literal', type: 'int', value: 4 } },
    };
    const expanded = expandComponentNode(instance, {
      macros: macroIndex([patchMacro]),
      nextCid: () => 'v1',
    });
    expect(expanded?.op).toBe('update_soldier');
    expect(expanded?.params.patch).toEqual({
      kind: 'patch',
      fields: { strength: { kind: 'literal', type: 'int', value: 4 } },
    });
  });

  const argsMacro: MacroDef = {
    id: 'assert-points',
    schemaVersion: 1,
    version: 1,
    kind: 'component',
    family: 'condition',
    slots: [],
    body: {
      op: 'state_assert',
      params: {
        path: { kind: 'literal', value: 'gamestate.forces.{seat}.points' },
        args: {
          kind: 'args',
          fields: {
            seat: { kind: 'hole', name: 'who' },
          },
        },
        cmp: { kind: 'literal', value: 'gte' },
        value: { kind: 'literal', type: 'int', value: 3 },
      },
    },
    display: {
      label: '点数断言',
      template: [
        { kind: 'text', text: '座次 ' },
        { kind: 'param', key: 'who' },
        { kind: 'text', text: ' 的点数足够' },
      ],
    },
  };

  it('args 字段 hole 用 stateArgTypeId 推导', () => {
    expect(validateMacroDef(argsMacro)).toEqual([]);
    expect(deriveMacroHoles(argsMacro).holes).toEqual([{ name: 'who', types: ['seat'] }]);

    const instance: MacroInstance = {
      kind: 'macro',
      macroId: 'assert-points',
      version: 1,
      params: { who: { kind: 'literal', type: 'seat', value: 2 } },
    };
    const expanded = expandComponentNode(instance, {
      macros: macroIndex([argsMacro]),
      nextCid: () => 'v1',
    });
    expect(expanded?.params.args).toEqual({
      kind: 'args',
      fields: { seat: { kind: 'literal', type: 'seat', value: 2 } },
    });
  });

  it('args hole 指向不存在的字段时报错', () => {
    const body = Array.isArray(argsMacro.body) ? argsMacro.body[0] : argsMacro.body;
    const broken: MacroDef = {
      ...argsMacro,
      body: {
        ...body,
        params: {
          ...body.params,
          args: {
            kind: 'args',
            fields: { unknown: { kind: 'hole', name: 'who' } },
          },
        },
      },
    };
    const issues = validateMacroDef(broken as MacroDef);
    expect(issues.some((entry) => entry.code === 'macro.hole_target')).toBe(true);
  });
});

describe('hole 默认类型只做提醒，不阻断', () => {
  // tile_owner_changed 的 to 位接受 owner 与 any<owner> 两种，交集长度 = 2
  const multi: MacroDef = {
    id: 'multi',
    schemaVersion: 1,
    version: 1,
    kind: 'component',
    family: 'condition',
    slots: [],
    body: {
      op: 'tile_owner_changed',
      params: {
        tile: { kind: 'literal', type: 'tile', value: 0 },
        from: { kind: 'literal', type: 'owner', value: 0 },
        to: { kind: 'hole', name: '参数1' },
      },
    },
    display: { label: '多类型参数', template: [{ kind: 'param', key: '参数1' }] },
  };

  it('未指定 holeDefaults 时给 warning，而不是 error', () => {
    const hit = validateMacroDef(multi).find((issue) => issue.code === 'macro.hole_default');
    expect(hit).toBeDefined();
    expect(hit?.severity).toBe('warning');
  });

  it('指定了交集内的类型就不再报', () => {
    const issues = validateMacroDef({ ...multi, holeDefaults: { 参数1: 'owner' } });
    expect(issues.some((issue) => issue.code === 'macro.hole_default')).toBe(false);
  });
});
