import { describe, expect, it } from 'vitest';
import { createTriggerModel, type TriggerDraftNode } from '../src/editor/legacy/trigger-model';
import { defOf } from '../src/editor/legacy/catalog';

function makeModel() {
  let uid = 1;
  let cid = 1;
  const state = {
    editing: null as null | { id: string; isNew?: boolean },
    cond: [] as TriggerDraftNode[],
    eff: [] as TriggerDraftNode[],
    free: [] as TriggerDraftNode[],
  };
  const map = {
    row: 5,
    column: 5,
    player_list: [
      { seat: 1, name: 'A' },
      { seat: 2, name: 'B' },
    ],
    triggers: [] as Array<Record<string, unknown>>,
  };
  const model = createTriggerModel({
    getState: () => state,
    getMap: () => map,
    nextUid: () => uid++,
    nextCid: () => `c${cid++}`,
    registerCid: () => undefined,
    patchParamsOf: (def: { params?: Array<{ patch?: boolean; key: string; [key: string]: unknown }> } | null) =>
      (def?.params || []).filter((p) => p.patch),
    patchDefaultValue: (p: { unchanged?: boolean; def?: string; type?: string }) =>
      p.unchanged ? 'unchanged' : (p.def ?? ''),
    specialPathComponent: (path: string) => ({ mode: 'state', path }),
  });
  return { model, state, map };
}

describe('legacy 触发器草稿模型', () => {
  it('newNode 预填默认值 / patchKey / textId', () => {
    const { model } = makeModel();
    const spawn = model.newNode('spawn_soldier', 'effect');
    expect(spawn.params).toMatchObject({ tile: '', force: '', strength: '', movement: 'false' });
    expect(spawn.cid).toBe('c1');

    const update = model.newNode('update_soldier', 'effect');
    expect(update.patchKey).toBe('strength');
    expect(update.params.strength).toBe('unchanged');

    const text = model.newNode('show_text', 'effect');
    expect(text.params.text_id).toBe('text_01');
    expect(text.textIdOrigin).toBe('text_01');
  });

  it('dslToNode 回填参数 / 组嵌套 / state_assert 模板', () => {
    const { model } = makeModel();
    const node = model.dslToNode({
      op: 'and',
      cid: 'c9',
      items: [
        {
          op: 'state_assert',
          path: 'gamestate.tiles.{tile}.terrain',
          args: { tile: 2 },
          cmp: '=',
          value: 0,
        },
        { op: 'turn_start', turn: 3 },
      ],
    });
    expect(node.op).toBe('and');
    expect(node.cid).toBe('c9');
    expect(node.children).toHaveLength(2);
    const assertNode = node.children[0];
    expect(assertNode.params.path).toBe('gamestate.tiles.{tile}.terrain');
    expect(assertNode.filterArgs?.tile).toBe(2);
    expect(assertNode.params.cmp).toBe('=');
    expect(assertNode.params.value).toBe('0');
  });

  it('collectTextIds / collectVarIds 包含编辑草稿与已提交触发器', () => {
    const { model, state, map } = makeModel();
    const text = model.newNode('show_text', 'effect');
    text.params.text_id = 'text_05';
    const declare = model.newNode('declare', 'effect');
    declare.params.var_id = 'v1';
    state.eff.push(text, declare);
    map.triggers.push({
      id: 't1',
      effects: [{ op: 'show_text', text_id: 'text_09' }, { op: 'declare', var_id: 'v2' }],
    });
    expect([...model.collectTextIds()].sort()).toEqual(['text_05', 'text_09']);
    expect([...model.collectVarIds()].sort()).toEqual(['v1', 'v2']);
  });

  it('findEntry / isAncestor 在嵌套树中工作', () => {
    const { model, state } = makeModel();
    const group = model.newNode('and', 'condition');
    const leaf = model.newNode('turn_start', 'condition');
    group.children.push(leaf);
    state.cond.push(group);
    expect(model.findEntry(leaf.uid)?.index).toBe(0);
    expect(model.isAncestor(leaf.uid, group)).toBe(true);
    expect(model.isAncestor(group.uid, group)).toBe(false);
  });

  it('encodePlacement 保持旧编码', () => {
    const { model } = makeModel();
    expect(model.encodePlacement({ kind: 'tile', tile: 12 })).toBe('tile:12');
    expect(model.encodePlacement({ kind: 'screen', position: 'top-right' })).toBe('screen:top-right');
    expect(model.encodePlacement(null)).toBe('');
  });

  it('nextTriggerId 跟随数量并避开已用 id', () => {
    const { model, map } = makeModel();
    map.triggers.push({ id: 'trigger_01' });
    expect(model.nextTriggerId()).toBe('trigger_02');
  });

  it('目录默认值仍来自 catalog', () => {
    const def = defOf('effect', 'spawn_soldier');
    expect(def?.params?.find((p) => p.key === 'movement')?.def).toBe('false');
  });
});
