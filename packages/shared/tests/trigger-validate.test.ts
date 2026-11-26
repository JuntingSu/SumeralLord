// P2 契约：实例校验的通过面与失败面（类型、slot、cid、ref_value、值库、版本）。
import { describe, expect, it } from 'vitest';
import {
  registerComponent,
  validateDocumentV4,
} from '../src/trigger/index.js';
import type { TriggerDefV4, TriggerDocumentV4 } from '../src/trigger/index.js';
import { DEMO_MAP_VIEW, DEMO_TRIGGERS, DEMO_VALUE_LIBRARY } from './fixtures/trigger-v4/demo.js';

const DOC_CTX = {
  map: DEMO_MAP_VIEW,
  triggerIds: DEMO_TRIGGERS.map((trigger) => trigger.id),
  textIds: ['opening_text', 'central_text', 'blue_text', 'text_1'],
  varIds: ['var_1'],
};

function cloneDoc(): TriggerDocumentV4 {
  return JSON.parse(
    JSON.stringify({
      trigger_schema_version: 4,
      triggers: DEMO_TRIGGERS,
      value_library: DEMO_VALUE_LIBRARY,
    }),
  ) as TriggerDocumentV4;
}

function codes(doc: TriggerDocumentV4): string[] {
  return validateDocumentV4(doc, DOC_CTX).map((item) => item.code);
}

describe('合法文档', () => {
  it('手写 v4 fixture 零 issue', () => {
    expect(validateDocumentV4(cloneDoc(), DOC_CTX)).toEqual([]);
  });
});

describe('版本门禁', () => {
  it('有触发器时必须 trigger_schema_version = 4', () => {
    const v2 = { ...cloneDoc(), trigger_schema_version: 2 };
    expect(codes(v2)).toContain('trigger.instance.schema_version');

    const missing = cloneDoc();
    delete missing.trigger_schema_version;
    expect(codes(missing)).toContain('trigger.instance.schema_version');
  });

  it('无触发器时允许缺省版本', () => {
    expect(validateDocumentV4({ triggers: [] }, DOC_CTX)).toEqual([]);
  });
});

describe('结构与参数', () => {
  it('未知 op', () => {
    const doc = cloneDoc();
    (doc.triggers![0] as TriggerDefV4).when = { op: 'nope', params: {} };
    expect(codes(doc)).toContain('trigger.instance.op_unknown');
  });

  it('缺少参数', () => {
    const doc = cloneDoc();
    (doc.triggers![0] as TriggerDefV4).when = { op: 'turn_start', params: {} };
    expect(codes(doc)).toContain('trigger.instance.param_missing');
  });

  it('字面量类型不符', () => {
    const doc = cloneDoc();
    (doc.triggers![0] as TriggerDefV4).when = {
      op: 'turn_start',
      params: { turn: { kind: 'literal', type: 'int', value: 'x' } },
    };
    expect(codes(doc)).toContain('trigger.instance.value_type');
  });

  it('listable:false 的参数不接受列表', () => {
    const doc = cloneDoc();
    (doc.triggers![0] as TriggerDefV4).effects.push({
      op: 'show_text',
      params: {
        text_id: { kind: 'literal', value: 't' },
        text: { kind: 'literal', value: 'x' },
        placement: { kind: 'literal', type: 'List<position>', value: [2] },
      },
    });
    expect(codes(doc)).toContain('trigger.instance.list_not_allowed');
  });

  it('relativeTile 是偏移类型，不能直接填地块参数', () => {
    const doc = cloneDoc();
    (doc.triggers![0] as TriggerDefV4).effects[1] = {
      op: 'spawn_soldier',
      params: {
        tile: { kind: 'literal', type: 'relativeTile', value: { q: 1, r: 0 } },
        force: { kind: 'literal', value: 1 },
        strength: { kind: 'literal', value: 1 },
        movement: { kind: 'literal', value: false },
      },
    };
    expect(codes(doc)).toContain('trigger.instance.value_type');
  });

  it('relative_tile 把偏移转成地块后可填地块参数', () => {
    const doc = cloneDoc();
    (doc.triggers![0] as TriggerDefV4).effects[1] = {
      op: 'spawn_soldier',
      params: {
        tile: {
          kind: 'value',
          node: {
            op: 'relative_tile',
            params: {
              anchor: { kind: 'literal', type: 'tile', value: 0 },
              dqr: { kind: 'literal', type: 'relativeTile', value: { q: 1, r: 0 } },
            },
          },
        },
        force: { kind: 'literal', value: 1 },
        strength: { kind: 'literal', value: 1 },
        movement: { kind: 'literal', value: false },
      },
    };
    expect(codes(doc)).not.toContain('trigger.instance.value_type');
  });

  it('activeWhen 未激活的参数出现即报错', () => {
    registerComponent({
      op: 'test_gated',
      family: 'condition',
      allowedIn: ['map'],
      params: [
        { key: 'a', type: { kind: 'static', accepted: ['bool'] } },
        {
          key: 'b',
          type: { kind: 'static', accepted: ['int'] },
          activeWhen: { eq: { param: 'a', value: true } },
        },
      ],
      provides: { bool: true },
      display: { label: 'gated', template: [{ kind: 'text', text: 'gated' }] },
      evaluate: () => true,
    });
    const doc = cloneDoc();
    (doc.triggers![0] as TriggerDefV4).when = {
      op: 'test_gated',
      params: { a: { kind: 'literal', value: false }, b: { kind: 'literal', value: 5 } },
    };
    expect(codes(doc)).toContain('trigger.instance.param_inactive');
  });

  it('触发器 id 重复', () => {
    const doc = cloneDoc();
    (doc.triggers as TriggerDefV4[]).push(JSON.parse(JSON.stringify(doc.triggers![0])));
    expect(codes(doc)).toContain('trigger.instance.id_duplicate');
  });

  it('地图 JSON 不允许 terrain 字段', () => {
    const doc = cloneDoc();
    (doc.triggers![0] as TriggerDefV4).terrain = { slot: 0, tile: 1, rule_id: 'x' };
    expect(codes(doc)).toContain('trigger.instance.terrain_field');
  });
});

describe('cid 与 ref_value', () => {
  it('cid 重复', () => {
    const doc = cloneDoc();
    (doc.triggers![0] as TriggerDefV4).components = [
      { cid: 'v1', node: { op: 'current_player', params: {} } },
      { cid: 'v1', node: { op: 'current_player', params: {} } },
    ];
    expect(codes(doc)).toContain('trigger.instance.cid_duplicate');
  });

  it('ref_value 指向不存在的 cid', () => {
    const doc = cloneDoc();
    (doc.triggers![0] as TriggerDefV4).effects[1] = {
      op: 'spawn_soldier',
      params: {
        tile: { kind: 'literal', value: 12 },
        force: { kind: 'value', node: { op: 'ref_value', params: { cid: { kind: 'literal', value: 'missing' } } } },
        strength: { kind: 'literal', value: 1 },
        movement: { kind: 'literal', value: false },
      },
    };
    expect(codes(doc)).toContain('trigger.instance.cid_missing');
  });

  it('ref_value 环', () => {
    const doc = cloneDoc();
    (doc.triggers![0] as TriggerDefV4).components = [
      { cid: 'v1', node: { op: 'ref_value', params: { cid: { kind: 'literal', value: 'v2' } } } },
      { cid: 'v2', node: { op: 'ref_value', params: { cid: { kind: 'literal', value: 'v1' } } } },
    ];
    (doc.triggers![0] as TriggerDefV4).effects = [];
    expect(codes(doc)).toContain('trigger.instance.cid_cycle');
  });

  it('trigger_fired 不能引用自身', () => {
    const doc: TriggerDocumentV4 = {
      trigger_schema_version: 4,
      triggers: [
        {
          id: 'self',
          when: {
            op: 'trigger_fired',
            params: { trigger_id: { kind: 'literal', type: 'triggerId', value: 'self' } },
          },
          effects: [],
        },
      ],
    };
    const issues = validateDocumentV4(doc, { ...DOC_CTX, triggerIds: ['self'] });
    expect(issues.map((item) => item.code)).toContain('trigger.instance.trigger_self');
  });
});

describe('语义校验', () => {
  it('行动顺序重复', () => {
    const doc = cloneDoc();
    (doc.triggers![0] as TriggerDefV4).effects.push({
      op: 'set_turn_order',
      params: { order: { kind: 'literal', type: 'List<seat>', value: [1, 1] } },
    });
    expect(codes(doc)).toContain('trigger.turn_order_duplicate');
  });

  it('选项为空', () => {
    const doc = cloneDoc();
    (doc.triggers![0] as TriggerDefV4).effects.push({
      op: 'show_choice_text',
      params: {
        text_id: { kind: 'literal', value: 'choice' },
        text: { kind: 'literal', value: '选一个' },
        placement: { kind: 'literal', type: 'position', value: 2 },
        options: { kind: 'literal', type: 'List<string>', value: [] },
      },
    });
    expect(codes(doc)).toContain('trigger.options_empty');
  });
});

describe('值库作用域', () => {
  it('值库只能放值组件', () => {
    const doc = cloneDoc();
    doc.value_library = [
      {
        cid: 'bad',
        node: {
          op: 'spawn_soldier',
          params: {
            tile: { kind: 'literal', value: 0 },
            force: { kind: 'literal', value: 1 },
            strength: { kind: 'literal', value: 1 },
            movement: { kind: 'literal', value: false },
          },
        },
      },
    ];
    expect(codes(doc)).toContain('trigger.instance.library_family');
  });

  it('值库 cid 重复', () => {
    const doc = cloneDoc();
    doc.value_library = [
      ...DEMO_VALUE_LIBRARY.map((entry) => JSON.parse(JSON.stringify(entry))),
      ...DEMO_VALUE_LIBRARY.map((entry) => JSON.parse(JSON.stringify(entry))),
    ];
    expect(codes(doc)).toContain('trigger.instance.library_cid_duplicate');
  });

  it('值库不能引用 trigger 作用域的 cid', () => {
    const doc = cloneDoc();
    doc.value_library = [
      { cid: 'lib_ref', node: { op: 'ref_value', params: { cid: { kind: 'literal', value: 'v1' } } } },
    ];
    expect(codes(doc)).toContain('trigger.instance.cid_missing');
  });
});

describe('self_tile 上下文', () => {
  const selfTileDoc = (): TriggerDocumentV4 => ({
    trigger_schema_version: 4,
    triggers: [
      {
        id: 'r1',
        when: {
          op: 'turn_start',
          params: { turn: { kind: 'literal', type: 'int', value: 1 } },
        },
        effects: [
          {
            op: 'spawn_soldier',
            params: {
              tile: { kind: 'value', node: { op: 'self_tile', params: {} } },
              force: { kind: 'literal', type: 'seat', value: 1 },
              strength: { kind: 'literal', type: 'int', value: 1 },
              movement: { kind: 'literal', type: 'bool', value: false },
            },
          },
        ],
      },
    ],
  });

  it('地形上下文允许，地图上下文报 op_context', () => {
    const terrain = validateDocumentV4(selfTileDoc(), { context: 'terrain' });
    expect(terrain.filter((item) => item.code === 'trigger.instance.op_context')).toEqual([]);

    const map = validateDocumentV4(selfTileDoc(), { context: 'map' });
    expect(map.filter((item) => item.code === 'trigger.instance.op_context')).toHaveLength(1);
  });
});

describe('relative_tile 上下文', () => {
  const relativeDoc = (): TriggerDocumentV4 => ({
    trigger_schema_version: 4,
    triggers: [
      {
        id: 'r1',
        when: {
          op: 'turn_start',
          params: { turn: { kind: 'literal', type: 'int', value: 1 } },
        },
        effects: [
          {
            op: 'spawn_soldier',
            params: {
              tile: {
                kind: 'value',
                node: {
                  op: 'relative_tile',
                  params: {
                    anchor: { kind: 'literal', type: 'tile', value: 0 },
                    dqr: { kind: 'literal', type: 'relativeTile', value: { q: 1, r: 0 } },
                  },
                },
              },
              force: { kind: 'literal', type: 'seat', value: 1 },
              strength: { kind: 'literal', type: 'int', value: 1 },
              movement: { kind: 'literal', type: 'bool', value: false },
            },
          },
        ],
      },
    ],
  });

  it('没有地图也能声明并通过校验', () => {
    const issues = validateDocumentV4(relativeDoc(), {});
    expect(issues.filter((item) => item.severity === 'error')).toEqual([]);
  });

  it('地图上下文按域校验锚点；无地图时跳过域检查', () => {
    const withMap = validateDocumentV4(relativeDoc(), {
      map: DEMO_MAP_VIEW,
      triggerIds: [],
      textIds: [],
      varIds: [],
    });
    expect(withMap.some((item) => item.code === 'trigger.instance.value_domain')).toBe(false);

    const outOfMap: TriggerDocumentV4 = JSON.parse(JSON.stringify(relativeDoc()));
    const effect = (outOfMap.triggers![0] as TriggerDefV4).effects[0] as unknown as {
      params: { tile: { node: { params: { anchor: { value: number } } } } };
    };
    effect.params.tile.node.params.anchor.value = 9999;
    const bad = validateDocumentV4(outOfMap, { map: DEMO_MAP_VIEW });
    expect(bad.some((item) => item.code === 'trigger.instance.value_domain')).toBe(true);
  });
});
