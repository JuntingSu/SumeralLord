// 地形规则 v4 编辑器模型：默认实例 → 提交 JSON → 校验 / 规范化 round-trip。
import { describe, expect, it } from 'vitest';
import type { TerrainLogic, TriggerDefV4 } from '@dl/shared';
import {
  ASSET_SCHEMA_VERSION,
  TERRAIN_RULES_V4_VERSION,
  getComponent,
  normalizeTerrainLogic,
  standardReachOffsets,
  validateTerrainRulesV4,
} from '@dl/shared';
import {
  createDraftDefault,
  fromTriggerDef,
  toTriggerDef,
  type DraftIds,
  type DraftTrigger,
} from '../src/editor/trigger/model/draft';

function makeIds(): DraftIds {
  let uid = 1;
  return { nextUid: () => uid++, nextCid: () => `c${uid}` };
}

const TERRAIN_CTX = { context: 'terrain' as const };

function defaultRule(ids: DraftIds): DraftTrigger {
  const when = createDraftDefault(getComponent('condition', 'soldier_enter')!, TERRAIN_CTX, ids);
  const effect = createDraftDefault(getComponent('effect', 'spawn_soldier')!, TERRAIN_CTX, ids);
  if (!('kind' in effect)) {
    effect.params.tile = { kind: 'literal', type: 'relativeTile', value: { q: 1, r: 0 } };
    effect.params.force = { kind: 'literal', type: 'seat', value: 1 };
    effect.params.strength = { kind: 'literal', type: 'int', value: 1 };
  }
  if (!('kind' in when)) {
    when.params.tile = { kind: 'literal', type: 'relativeTile', value: { q: 0, r: 0 } };
  }
  return {
    id: 'rule_1',
    priority: 0,
    once: true,
    repeatable: false,
    when,
    effects: [effect],
    components: [],
  };
}

function logicWith(rules: TriggerDefV4[]): TerrainLogic {
  return {
    schema_version: ASSET_SCHEMA_VERSION,
    connectivity: 'NORMAL',
    is_stronghold: false,
    counter: 1,
    inactivity: { enter: null, contact: null },
    like: null,
    reach_in: standardReachOffsets(),
    reach_out: standardReachOffsets(),
    style: { color: '#4a5d3a', transparent: false },
    rule_schema_version: TERRAIN_RULES_V4_VERSION,
    rules,
  };
}

describe('地形规则 v4 编辑器', () => {
  it('默认规则提交后通过校验并可 round-trip', () => {
    const ids = makeIds();
    const def = toTriggerDef(defaultRule(ids));
    expect(validateTerrainRulesV4([def])).toEqual([]);

    const back = fromTriggerDef(def, makeIds());
    expect(toTriggerDef(back)).toEqual(def);
  });

  it('嵌套条件槽（and）与值组件保持结构', () => {
    const ids = makeIds();
    const rule = defaultRule(ids);
    const andDef = getComponent('condition', 'and')!;
    const and = createDraftDefault(andDef, TERRAIN_CTX, ids);
    if ('kind' in and) throw new Error('unexpected macro');
    const child = createDraftDefault(getComponent('condition', 'soldier_leave')!, TERRAIN_CTX, ids);
    if ('kind' in child) throw new Error('unexpected macro');
    child.params.tile = { kind: 'literal', type: 'relativeTile', value: { q: 0, r: 1 } };
    and.slots = { items: [child] };
    rule.when = and;

    const def = toTriggerDef(rule);
    expect(validateTerrainRulesV4([def])).toEqual([]);
    const when = def.when as { op: string; slots?: Record<string, unknown> };
    expect(when.op).toBe('and');
    expect(Array.isArray(when.slots?.items)).toBe(true);
  });

  it('规范化保留相对地块类型标签', () => {
    const def = toTriggerDef(defaultRule(makeIds()));
    const normalized = normalizeTerrainLogic(logicWith([def]));
    expect(normalized).not.toBeNull();
    expect(normalized!.rules).toHaveLength(1);
    const effect = normalized!.rules[0].effects[0] as {
      params: { tile: { type?: string; value: unknown } };
    };
    expect(effect.params.tile.type).toBe('relativeTile');
    expect(effect.params.tile.value).toEqual({ q: 1, r: 0 });
  });

  it('非法规则给出可读错误', () => {
    const rule = toTriggerDef(defaultRule(makeIds()));
    const broken = { ...rule, id: '' };
    expect(validateTerrainRulesV4([broken]).some((issue) => issue.severity === 'error')).toBe(true);
    const duplicate = validateTerrainRulesV4([rule, rule]);
    expect(duplicate.some((issue) => issue.code.includes('id_duplicate'))).toBe(true);
  });

  it('list_value 列表值按 List<元素类型> 保存并通过校验', () => {
    const rule: TriggerDefV4 = {
      id: 'list',
      when: { op: 'turn_start', params: { turn: { kind: 'literal', type: 'int', value: 1 } } },
      effects: [
        {
          op: 'spawn_soldier',
          params: {
            tile: { kind: 'literal', type: 'relativeTile', value: { q: 0, r: 0 } },
            force: { kind: 'literal', type: 'seat', value: 1 },
            strength: {
              kind: 'value',
              node: {
                op: 'list_value',
                params: { items: { kind: 'literal', type: 'List<int>', value: [1, 2] } },
              },
            },
            movement: { kind: 'literal', type: 'bool', value: false },
          },
        },
      ],
    };
    expect(validateTerrainRulesV4([rule])).toEqual([]);
    const normalized = normalizeTerrainLogic(logicWith([rule]));
    expect(normalized).not.toBeNull();
    const params = (normalized!.rules[0].effects[0] as { params: Record<string, unknown> }).params;
    expect(params.strength).toMatchObject({
      kind: 'value',
      node: { op: 'list_value', params: { items: { type: 'List<int>', value: [1, 2] } } },
    });
  });
});
