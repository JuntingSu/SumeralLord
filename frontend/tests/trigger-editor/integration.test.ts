// 集成：EditorDoc → TriggerDefV4 → shared 校验/编译；宏展开与地形规则。
import { describe, expect, it } from 'vitest';
import type { MacroDef, TriggerDefV4 } from '@dl/shared';
import { compileTrigger, makeContext, validateTerrainRulesV4, validateTrigger } from '@dl/shared';
import { fromTriggerDef } from '../../src/editor/trigger/editor/model/from-shared';
import { buildTriggerDef } from '../../src/editor/trigger/editor/model/to-shared';
import { createAllocator } from '../../src/editor/trigger/editor/model/types';

/** 地形规则里的 tile 参数：当前坐标 + 轴向偏移。 */
const selfOffset = (q: number, r: number) => ({
  kind: 'value' as const,
  node: {
    op: 'relative_tile',
    params: {
      anchor: { kind: 'value' as const, node: { op: 'self_tile', params: {} } },
      dqr: { kind: 'literal' as const, type: 'relativeTile' as const, value: { q, r } },
    },
  },
});

function mapDef(): TriggerDefV4 {
  return {
    id: 't1',
    when: {
      op: 'turn_start',
      params: { turn: { kind: 'literal', type: 'int', value: 1 } },
    },
    effects: [
      {
        op: 'spawn_soldier',
        params: {
          tile: { kind: 'literal', type: 'tile', value: 0 },
          force: { kind: 'literal', type: 'seat', value: 1 },
          strength: { kind: 'literal', type: 'int', value: 2 },
          movement: { kind: 'literal', type: 'bool', value: false },
        },
      },
    ],
  };
}

describe('编辑器集成', () => {
  it('地图：round-trip 后 shared 校验与编译通过', () => {
    const doc = fromTriggerDef(mapDef(), createAllocator());
    const def = buildTriggerDef(doc, { id: 't1', priority: 0, once: false, repeatable: false });
    const issues = validateTrigger(def, makeContext({ context: 'map', triggerIds: ['t1'] }));
    expect(issues.filter((issue) => issue.severity === 'error')).toEqual([]);
    const compiled = compileTrigger(def);
    expect(compiled.when.op).toBe('turn_start');
    expect(compiled.effects[0].op).toBe('spawn_soldier');
  });

  it('宏实例编译期展开成 body', () => {
    const macro: MacroDef = {
      id: 'm-spawn',
      schemaVersion: 1,
      version: 1,
      kind: 'component',
      family: 'effect',
      slots: [],
      body: {
        op: 'spawn_soldier',
        params: {
          tile: { kind: 'hole', name: 'tile' },
          force: { kind: 'hole', name: 'force' },
          strength: { kind: 'hole', name: 'strength' },
        },
      },
      display: { label: '生成兵', template: [{ kind: 'text', text: '生成兵' }] },
    };
    const trigger: TriggerDefV4 = {
      id: 't2',
      when: { op: 'turn_start', params: { turn: { kind: 'literal', type: 'int', value: 1 } } },
      effects: [
        {
          kind: 'macro',
          macroId: 'm-spawn',
          version: 1,
          params: {
            tile: { kind: 'literal', type: 'tile', value: 0 },
            force: { kind: 'literal', type: 'seat', value: 1 },
            strength: { kind: 'literal', type: 'int', value: 4 },
          },
        },
      ],
    };
    const compiled = compileTrigger(trigger, { macros: [macro] });
    expect(compiled.effects[0].op).toBe('spawn_soldier');
    expect((compiled.effects[0].params.strength as { value: number }).value).toBe(4);
  });

  it('地形规则通过 validateTerrainRulesV4', () => {
    const rule: TriggerDefV4 = {
      id: 'rule_1',
      when: {
        op: 'soldier_enter',
        params: { tile: selfOffset(0, 0) },
      },
      effects: [
        {
          op: 'spawn_soldier',
          params: {
            tile: selfOffset(1, 0),
            force: { kind: 'literal', type: 'seat', value: 1 },
            strength: { kind: 'literal', type: 'int', value: 1 },
            movement: { kind: 'literal', type: 'bool', value: false },
          },
        },
      ],
    };
    expect(validateTerrainRulesV4([rule]).filter((issue) => issue.severity === 'error')).toEqual([]);
  });
});
