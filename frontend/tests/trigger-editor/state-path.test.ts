// 状态路径类型在编辑器侧的单源化：预期值类型、cmp 裁剪、换路径清理、未激活参数不落库。
import { describe, expect, it } from 'vitest';
import type { TriggerDefV4 } from '@dl/shared';
import { getComponent } from '@dl/shared';
import { acceptedTypesFor } from '../../src/editor/trigger/editor/model/param-types';
import { fromTriggerDef } from '../../src/editor/trigger/editor/model/from-shared';
import { buildTriggerDef } from '../../src/editor/trigger/editor/model/to-shared';
import { createAllocator, type EditorComponentNode } from '../../src/editor/trigger/editor/model/types';
import { createEditorState, editorReducer } from '../../src/editor/trigger/editor/state/editor-reducer';
import { buildSlotModel, slotOptions } from '../../src/editor/trigger/editor/ui/slot/model';
import { hasSlotMenuContent } from '../../src/editor/trigger/editor/ui/slot/SlotMenu';

const OWNER_PATH = 'gamestate.tiles.{tile}.soldier.owner';

function triggerDef(): TriggerDefV4 {
  return {
    id: 't1',
    when: {
      op: 'state_assert',
      params: {
        path: { kind: 'literal', value: OWNER_PATH },
        args: { kind: 'args', fields: { tile: { kind: 'literal', type: 'tile', value: 0 } } },
        cmp: { kind: 'literal', value: '=' },
        value: { kind: 'literal', type: 'owner', value: 1 },
      },
    },
    effects: [],
  };
}

function conditionOf(def: TriggerDefV4): EditorComponentNode {
  const doc = fromTriggerDef(def, createAllocator());
  if (!doc.condition || doc.condition.kind !== 'component') throw new Error('missing condition');
  return doc.condition;
}

const META = { id: 't1', priority: 0, once: false, repeatable: false };

describe('状态路径类型', () => {
  it('预期值类型由路径直接推导，不依赖 mapView', () => {
    const def = getComponent('condition', 'state_assert');
    if (!def) throw new Error('missing state_assert');
    const valueParam = def.params.find((param) => param.key === 'value');
    if (!valueParam) throw new Error('missing value param');
    expect(acceptedTypesFor(conditionOf(triggerDef()), valueParam)).toEqual(['owner']);
  });

  it('cmp 选项按路径 kind 裁剪', () => {
    const def = getComponent('condition', 'state_assert');
    if (!def) throw new Error('missing state_assert');
    const cmpParam = def.params.find((param) => param.key === 'cmp');
    if (!cmpParam) throw new Error('missing cmp param');
    const node = conditionOf(triggerDef());
    const slot = buildSlotModel({
      node,
      param: cmpParam,
      path: 'cmp',
      value: undefined,
      accepted: ['compare'],
      context: 'map',
      doc: fromTriggerDef(triggerDef(), createAllocator()),
      mapView: null,
      disabled: false,
    });
    expect((slotOptions(slot) ?? []).map((option) => option.value)).toEqual(['=', '!=', 'changed']);
  });
});

describe('换路径', () => {
  it('重建路径参数并重置预期值', () => {
    const doc = fromTriggerDef(triggerDef(), createAllocator());
    let state = createEditorState(doc, createAllocator());
    const uid = (doc.condition as EditorComponentNode).uid;
    state = editorReducer(state, {
      type: 'setStatePath',
      uid,
      path: 'gamestate.turn',
      value: { kind: 'literal', type: 'int', value: 0 },
    });
    const node = state.doc.condition as EditorComponentNode;
    expect(node.params.path).toEqual({ kind: 'literal', type: 'statePath', value: 'gamestate.turn' });
    expect(node.params.args).toBeUndefined();
    expect(node.params.value).toEqual({ kind: 'literal', type: 'int', value: 0 });
  });

  it('cmp=changed 时预期值不落库', () => {
    const doc = fromTriggerDef(triggerDef(), createAllocator());
    let state = createEditorState(doc, createAllocator());
    const uid = (doc.condition as EditorComponentNode).uid;
    state = editorReducer(state, {
      type: 'setParam',
      uid,
      path: 'cmp',
      value: { kind: 'literal', type: 'compare', value: 'changed' },
    });
    const built = buildTriggerDef(state.doc, META);
    const params = (built.when as { params: Record<string, unknown> }).params;
    expect(params.cmp).toEqual({ kind: 'literal', type: 'compare', value: 'changed' });
    expect(params.value).toBeUndefined();
  });
});

describe('参数 "…" 菜单收敛', () => {
  const pickers = {
    pickTile: async () => null,
    pickRelativeTile: async () => null,
    pickSeatOrder: async () => null,
    pickPosition: async () => null,
    pickTextId: async () => null,
    pickVarId: async () => null,
    pickTriggerId: async () => null,
    pickValue: async () => null,
  };
  const baseProfile = {
    context: 'map',
    families: ['condition', 'effect', 'value'],
    showConditionArea: true,
    showEffectArea: true,
    showValueBody: false,
    allowMacros: true,
    allowHole: false,
    allowSlotRef: false,
    allowNestedMacros: false,
    isOpAllowed: () => true,
    pickers,
    validate: () => [],
    serialize: () => ({}),
  };

  function pathSlotAndState() {
    const doc = fromTriggerDef(triggerDef(), createAllocator());
    const state = createEditorState(doc, createAllocator());
    const node = doc.condition as EditorComponentNode;
    const def = getComponent('condition', 'state_assert');
    if (!def) throw new Error('missing state_assert');
    const param = def.params.find((entry) => entry.key === 'path');
    if (!param) throw new Error('missing path param');
    const slot = buildSlotModel({
      node,
      param,
      path: 'path',
      value: { kind: 'literal', type: 'statePath', value: OWNER_PATH },
      accepted: param.type.accepted,
      context: 'map',
      doc,
      mapView: null,
      disabled: false,
    });
    return { slot, state };
  }

  it('状态路径没有可选项时不显示 "…"', () => {
    const { slot, state } = pathSlotAndState();
    expect(
      hasSlotMenuContent(slot, undefined, true, {
        state,
        profile: baseProfile as never,
        slotRefs: [],
      }),
    ).toBe(false);
  });

  it('宏 profile 有 statePath 洞时保留 "…"', () => {
    const { slot, state } = pathSlotAndState();
    expect(
      hasSlotMenuContent(slot, undefined, true, {
        state,
        profile: { ...baseProfile, context: 'macro', allowHole: true } as never,
        holeOptions: ['p'],
        holeTypes: { p: ['statePath'] },
        slotRefs: [],
      }),
    ).toBe(true);
  });
});
