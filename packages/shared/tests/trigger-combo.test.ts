import { describe, expect, it } from 'vitest';
import {
  TRIGGER_COMBO_SCHEMA_VERSION,
  normalizeTriggerComboLogic,
  triggerComboPublishError,
  validateTerrainLogic,
  validateTriggerComboDraft,
  validateTriggerComboLogic,
  type TriggerComboLogic,
} from '../src/index.js';

function validCombo(overrides: Partial<TriggerComboLogic> = {}): TriggerComboLogic {
  return {
    schema_version: TRIGGER_COMBO_SCHEMA_VERSION,
    combo_kind: 'condition',
    component_name: '地块地形断言',
    description: '地块 x 的地形为平原',
    params: [{ id: 'p1', name: 'x', type: 'tile' }],
    fragment: {
      kind: 'condition',
      nodes: [
        {
          uid: 1,
          cid: 'c1',
          kind: 'condition',
          op: 'state_assert',
          children: [],
          params: {
            path: 'gamestate.tiles.{tile}.terrain',
            cmp: '=',
            value: '0',
            value_mode: 'literal',
          },
          filterArgs: { tile: { mode: 'param', paramId: 'p1' } },
        },
      ],
    },
    input: [
      { type: 'text', text: '地形 ' },
      { type: 'param', paramId: 'p1' },
      { type: 'text', text: ' 为平原' },
    ],
    ...overrides,
  };
}

describe('validateTriggerComboLogic', () => {
  it('接受合法组合', () => {
    expect(validateTriggerComboLogic(validCombo())).toBeNull();
  });

  it('接受未使用的参数（保存草稿）', () => {
    const logic = validCombo();
    logic.params.push({ id: 'p2', name: 'y', type: 'force' });
    expect(validateTriggerComboLogic(logic)).toBeNull();
  });

  it('拒绝错误的 schema_version / 组合类型', () => {
    expect(
      validateTriggerComboLogic(validCombo({ schema_version: 2 as never })),
    ).not.toBeNull();
    expect(
      validateTriggerComboLogic(validCombo({ combo_kind: 'other' as never })),
    ).not.toBeNull();
  });

  it('拒绝非法组件名、重复参数名、非法类型', () => {
    expect(validateTriggerComboLogic(validCombo({ component_name: '' }))).not.toBeNull();
    expect(
      validateTriggerComboLogic(
        validCombo({
          params: [
            { id: 'p1', name: 'x', type: 'tile' },
            { id: 'p2', name: 'x', type: 'seat' },
          ],
        }),
      ),
    ).not.toBeNull();
    expect(
      validateTriggerComboLogic(
        validCombo({ params: [{ id: 'p1', name: 'x', type: 'nope' as never }] }),
      ),
    ).not.toBeNull();
  });

  it('拒绝非 int/bool 的文本映射与非法映射值', () => {
    expect(
      validateTriggerComboLogic(
        validCombo({
          params: [
            {
              id: 'p1',
              name: 'x',
              type: 'text',
              mapping: [{ label: '甲', value: 1 as never }],
            },
          ],
        }),
      ),
    ).not.toBeNull();
    expect(
      validateTriggerComboLogic(
        validCombo({
          params: [
            {
              id: 'p1',
              name: 'x',
              type: 'int',
              mapping: [{ label: '甲', value: 1.5 }],
            },
          ],
        }),
      ),
    ).not.toBeNull();
  });

  it('拒绝第二区/组合内容引用不存在的参数', () => {
    expect(
      validateTriggerComboLogic(
        validCombo({ input: [{ type: 'param', paramId: 'missing' }] }),
      ),
    ).not.toBeNull();
    const logic = validCombo();
    (logic.fragment.nodes![0] as Record<string, unknown>).refs = {
      tile: { mode: 'param', paramId: 'missing' },
    };
    expect(validateTriggerComboLogic(logic)).not.toBeNull();
  });

  it('拒绝与组合类型不一致的 fragment', () => {
    expect(
      validateTriggerComboLogic(
        validCombo({ combo_kind: 'value', fragment: { kind: 'condition', nodes: [] } }),
      ),
    ).not.toBeNull();
  });

  it('地形逻辑不能通过组合校验，反之亦然', () => {
    expect(validateTerrainLogic(validCombo())).not.toBeNull();
    expect(
      validateTriggerComboLogic({
        schema_version: TRIGGER_COMBO_SCHEMA_VERSION,
        combo_kind: 'value',
        component_name: 'x',
        description: '',
        params: [],
        fragment: { kind: 'value', value: { mode: 'state', path: 'gamestate.turn' } },
        input: [],
      }),
    ).toBeNull();
  });
});

describe('normalizeTriggerComboLogic', () => {
  it('param 槽只保留参数引用，删除原字面值', () => {
    const logic = validCombo();
    const node = logic.fragment.nodes![0] as Record<string, unknown>;
    node.params = { ...(node.params as Record<string, unknown>), tile: '3' };
    node.refs = { tile: { mode: 'param', paramId: 'p1' } };
    const normalized = normalizeTriggerComboLogic(logic)!;
    const normalizedNode = normalized.fragment.nodes![0] as Record<string, unknown>;
    expect((normalizedNode.params as Record<string, unknown>).tile).toBeUndefined();
    expect(normalizedNode.refs).toEqual({ tile: { mode: 'param', paramId: 'p1' } });
  });

  it('断言预期值为 param 时删除 value / value_ref', () => {
    const logic = validCombo();
    const node = logic.fragment.nodes![0] as Record<string, unknown>;
    node.specialValues = { value: { mode: 'param', paramId: 'p1' } };
    node.params = {
      ...(node.params as Record<string, unknown>),
      value: '平原',
      value_ref: 'gamestate.turn',
    };
    const normalized = normalizeTriggerComboLogic(logic)!;
    const params = (normalized.fragment.nodes![0] as Record<string, unknown>).params as Record<
      string,
      unknown
    >;
    expect(params.value).toBeUndefined();
    expect(params.value_ref).toBeUndefined();
  });
});

describe('triggerComboPublishError', () => {
  it('合法完整组合可以发布', () => {
    expect(triggerComboPublishError(validCombo())).toBeNull();
  });

  it('未使用的暴露参数阻止发布', () => {
    const logic = validCombo();
    logic.params.push({ id: 'p2', name: 'y', type: 'force' });
    expect(triggerComboPublishError(logic)).not.toBeNull();
  });

  it('使用了但没放入第二区的参数阻止发布', () => {
    const logic = validCombo({ input: [{ type: 'text', text: '地形 x' }] });
    expect(triggerComboPublishError(logic)).not.toBeNull();
  });

  it('空组合阻止发布', () => {
    expect(
      triggerComboPublishError(validCombo({ fragment: { kind: 'condition', nodes: [] } })),
    ).not.toBeNull();
  });

  it('值组合缺少组合值阻止发布', () => {
    expect(
      triggerComboPublishError(
        validCombo({ combo_kind: 'value', fragment: { kind: 'value' } }),
      ),
    ).not.toBeNull();
  });
});

describe('validateTriggerComboDraft', () => {
  it('校验组合名、tag 与逻辑', () => {
    expect(validateTriggerComboDraft({ name: '测试组合', tags: [], logic: validCombo() })).toBeNull();
    expect(validateTriggerComboDraft({ name: '', tags: [], logic: validCombo() })).not.toBeNull();
    expect(
      validateTriggerComboDraft({ name: '测试组合', tags: ['a', 'a'], logic: validCombo() }),
    ).not.toBeNull();
  });
});
