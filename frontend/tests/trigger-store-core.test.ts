// P5.4 草稿会话核心：创建/提交/槽位编辑/值库导入。
import { describe, expect, it } from 'vitest';
import type { DefaultContext, MacroDef, MapFileData, TriggerDefV4, ValueLibraryEntry } from '@dl/shared';
import { getComponent } from '@dl/shared';
import { createDraftDefault, type DraftIds } from '../src/editor/trigger/model/draft';
import { buildEditorMapView } from '../src/editor/trigger/model/map-context';
import {
  attachRef,
  createDraftTrigger,
  createFreeValue,
  importLibraryEntry,
  insertSlotChild,
  loadDraftTrigger,
  removeSlotChild,
  setParamValue,
  submitDraftTrigger,
  type DraftSessionContext,
} from '../src/editor/trigger/model/store-core';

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

function makeContext(triggerIds = ['t'], macros: MacroDef[] = []): DraftSessionContext {
  let uid = 1;
  let cid = 1;
  const ids: DraftIds = { nextUid: () => uid++, nextCid: () => `c${cid++}` };
  const mapView = buildEditorMapView(makeMap());
  const defaults: DefaultContext = {
    map: mapView,
    context: 'map',
    generateId: (kind) => `${kind}_1`,
  };
  return { ids, defaults, mapView, triggerIds, textIds: [], varIds: [], macros };
}

describe('草稿会话核心', () => {
  it('创建默认触发器并提交', () => {
    const context = makeContext();
    const trigger = createDraftTrigger('t', context);
    expect(trigger.when).toMatchObject({ op: 'turn_start' });
    const result = submitDraftTrigger(trigger, context);
    expect(result.issues).toEqual([]);
    expect(result.def?.id).toBe('t');
    expect(result.def?.when.op).toBe('turn_start');
  });

  it('加载后提交保持等价', () => {
    const def: TriggerDefV4 = {
      id: 't',
      priority: 0,
      once: false,
      repeatable: false,
      when: {
        op: 'turn_start',
        params: { turn: { kind: 'literal', type: 'int', value: 1 } },
      },
      effects: [],
    };
    const context = makeContext();
    const draft = loadDraftTrigger(def, context.ids);
    expect(submitDraftTrigger(draft, context).def).toEqual(def);
  });

  it('非法参数返回带 path 的 error', () => {
    const context = makeContext();
    const trigger = createDraftTrigger('t', context);
    setParamValue(trigger.when, 'turn', { kind: 'literal', type: 'int', value: 'x' });
    const result = submitDraftTrigger(trigger, context);
    expect(result.def).toBeNull();
    expect(result.issues.some((item) => item.code === 'trigger.instance.value_type')).toBe(true);
  });

  it('槽位插入与删除', () => {
    const context = makeContext();
    const andDef = getComponent('condition', 'and');
    const turnDef = getComponent('condition', 'turn_start');
    if (!andDef || !turnDef) throw new Error('missing defs');

    const root = createDraftDefault(andDef, context.defaults, context.ids);
    const child = createDraftDefault(turnDef, context.defaults, context.ids);
    expect(insertSlotChild(root, root.uid, 'items', child)).toBe(true);
    const items = root.slots?.items;
    expect(Array.isArray(items)).toBe(true);
    if (!Array.isArray(items)) throw new Error('expected list');
    expect(items).toHaveLength(2);

    const next = removeSlotChild(root, child.uid);
    if (!next || 'kind' in next) throw new Error('unexpected root');
    const after = next.slots?.items;
    expect(Array.isArray(after)).toBe(true);
    if (Array.isArray(after)) expect(after).toHaveLength(1);
  });

  it('值库导入分配新 cid；attachRef 生成 ref_value', () => {
    const context = makeContext();
    const entry: ValueLibraryEntry = {
      cid: 'lib',
      node: { op: 'current_player', params: {} },
    };
    const imported = importLibraryEntry(entry, context);
    expect(imported.cid).toBe('c1');
    expect(imported.op).toBe('current_player');

    const turnDef = getComponent('value', 'current_player');
    if (!turnDef) throw new Error('missing current_player');
    const free = createFreeValue(turnDef, context);
    expect(free.cid).toBe('c2');

    const effectDef = getComponent('effect', 'spawn_soldier');
    if (!effectDef) throw new Error('missing spawn_soldier');
    const effect = createDraftDefault(effectDef, context.defaults, context.ids);
    attachRef(effect, 'force', 'c1', context.ids);
    const force = effect.params.force;
    expect(force.kind).toBe('value');
    if (force.kind === 'value' && !('kind' in force.node)) {
      expect(force.node.op).toBe('ref_value');
      expect(force.node.params.cid).toEqual({ kind: 'literal', value: 'c1' });
    }
  });

  it('含宏实例的触发器提交使用地图宏表', () => {
    const macro: MacroDef = {
      id: 'cp2_spawn_at',
      schemaVersion: 1,
      version: 1,
      kind: 'component',
      family: 'effect',
      slots: [],
      body: {
        op: 'spawn_soldier',
        params: {
          tile: { kind: 'hole', name: 'target' },
          force: { kind: 'literal', value: 1 },
          strength: { kind: 'literal', value: 3 },
          movement: { kind: 'literal', value: false },
        },
      },
      display: {
        label: '在目标生成兵',
        template: [{ kind: 'text', text: '在目标生成兵' }],
      },
    };
    const context = makeContext(['t'], [macro]);
    const trigger = createDraftTrigger('t', context);
    trigger.effects.push({
      uid: 999,
      kind: 'macro',
      macroId: macro.id,
      version: macro.version,
      params: { target: { kind: 'literal', type: 'tile', value: 0 } },
    });

    const submitted = submitDraftTrigger(trigger, context);
    expect(submitted.issues).toEqual([]);
    expect(submitted.def?.effects[0]).toMatchObject({
      kind: 'macro',
      macroId: 'cp2_spawn_at',
      version: 1,
    });

    const missing = submitDraftTrigger(trigger, { ...context, macros: [] });
    expect(missing.def).toBeNull();
    expect(missing.issues.some((item) => item.code === 'trigger.instance.macro_missing')).toBe(true);
  });
});
