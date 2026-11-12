// 调试导入：占位触发器写入与宏资产归一化/去重。
import { describe, expect, it } from 'vitest';
import type { MacroDef, MapFileData, TriggerDefV4 } from '@dl/shared';
import {
  appendTriggerToMap,
  mergeMacroIntoMap,
  normalizeImportedMacro,
  parseTriggerJson,
} from '../src/editor/trigger/model/debug-import';

function makeMap(): MapFileData {
  return {
    id: 'm',
    version: 1,
    title: '测试',
    description: '',
    author: 'a',
    timestamp: '2026-01-01 00:00:00.0',
    row: 2,
    column: 1,
    random_spawn: false,
    cylindrical_map: false,
    fog_mode: false,
    online_time_settings: { total_time: 0, round_time: 0, time_bonus: 0 },
    tags: [],
    player_num: 1,
    player_list: [{ name: '红方', team: 1, computer: 255, seat: 1, flag: 1 }],
    battlefield: [
      [0, 128, 0],
      [0, 128, 0],
    ],
  } as MapFileData;
}

function triggerDef(id = 'cp1_turn_start'): TriggerDefV4 {
  return {
    id,
    priority: 0,
    once: true,
    when: {
      op: 'turn_start',
      params: { turn: { kind: 'literal', type: 'int', value: 1 } },
    },
    effects: [],
  };
}

function macroDef(version = 1, strength = 3): MacroDef {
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

describe('调试导入', () => {
  it('解析合法触发器 JSON 并写入 map.triggers', () => {
    const parsed = parseTriggerJson(JSON.stringify(triggerDef()));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const map = makeMap();
    appendTriggerToMap(map, parsed.value);
    expect(map.trigger_schema_version).toBe(4);
    expect(map.triggers).toHaveLength(1);
    expect(map.triggers?.[0].id).toBe('cp1_turn_start');

    appendTriggerToMap(map, triggerDef('second'));
    expect(map.triggers?.map((entry) => entry.id)).toEqual(['cp1_turn_start', 'second']);
  });

  it('非法触发器 JSON 不写入', () => {
    expect(parseTriggerJson('{').ok).toBe(false);
    expect(parseTriggerJson('{"id":"x"}').ok).toBe(false);
    expect(parseTriggerJson('{"id":"x","when":{},"effects":{}}').ok).toBe(false);
  });

  it('宏导入按资产版本 pin，旧版组合被拒绝', () => {
    const normalized = normalizeImportedMacro(
      { schema_version: 2, macro: macroDef(9, 5) },
      1,
    );
    expect(normalized.ok).toBe(true);
    if (!normalized.ok) return;
    expect(normalized.value.version).toBe(1);
    expect(normalized.value.id).toBe('cp2_spawn_at');

    const legacy = normalizeImportedMacro({ schema_version: 1 }, 1);
    expect(legacy.ok).toBe(false);
    if (!legacy.ok) expect(legacy.message).toContain('旧版组合资产');

    const wrongKind = normalizeImportedMacro({ schema_version: 2 }, 1);
    expect(wrongKind.ok).toBe(false);
  });

  it('map.macros 按 id@version 去重', () => {
    const map = makeMap();
    expect(mergeMacroIntoMap(map, macroDef(1, 3))).toBe(true);
    expect(mergeMacroIntoMap(map, macroDef(1, 5))).toBe(false);
    expect(map.macros).toHaveLength(1);
    expect(map.macros?.[0].version).toBe(1);

    expect(mergeMacroIntoMap(map, macroDef(2, 5))).toBe(true);
    expect(map.macros).toHaveLength(2);
  });
});
