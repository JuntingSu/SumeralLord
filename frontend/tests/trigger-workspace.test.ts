import { beforeEach, describe, expect, it } from 'vitest';
import { createDefaultMap } from '../src/editor/core/map';
import { useEditorStore } from '../src/editor/store/editorStore';
import { useTriggerWorkspace } from '../src/editor/trigger/workspace-store';
import * as ValueModel from '../src/editor/legacy/trigger-value-model';

function reset() {
  useTriggerWorkspace.setState({
    editing: null,
    cond: [],
    eff: [],
    free: [],
    freeValues: [],
    folders: [],
    folderTriggers: {},
    folderMapId: null,
    pick: null,
    dialog: null,
    ctxMenu: null,
    hint: '',
    hintError: false,
    version: 0,
  });
}

function setMap(triggers: unknown[]) {
  const map = createDefaultMap(3, 3, 2) as ReturnType<typeof createDefaultMap> & {
    triggers?: unknown[];
  };
  map.triggers = triggers;
  useEditorStore.setState({
    map,
    editorId: `test_${Math.random()}`,
    undoStack: [],
    redoStack: [],
  });
  useTriggerWorkspace.getState().initForMap();
}

describe('trigger workspace', () => {
  beforeEach(reset);

  it('改名时同步 trigger_fired、firedCounts 路径、文本占位符与草稿', () => {
    setMap([
      {
        id: 'old',
        when: {
          op: 'and',
          items: [
            {
              op: 'state_assert',
              path: 'gamestate.triggerRuntime.firedCounts.old',
              cmp: '=',
              value: 0,
            },
          ],
        },
        effects: [
          {
            op: 'show_text',
            text_id: 'text_01',
            text: 'count {gamestate.triggerRuntime.firedCounts.old}',
            placement: { kind: 'screen', position: 'top-right' },
          },
        ],
      },
      { id: 'other', when: { op: 'trigger_fired', trigger_id: 'old' }, effects: [] },
    ]);
    useTriggerWorkspace.getState().startEditTrigger('other');

    expect(useTriggerWorkspace.getState().renameTrigger('old', 'new')).toBe(true);

    const map = useEditorStore.getState().map as ReturnType<typeof createDefaultMap> & {
      triggers?: Array<Record<string, any>>;
    };
    const renamed = map.triggers?.find((t) => t.id === 'new');
    const other = map.triggers?.find((t) => t.id === 'other');
    expect(renamed).toBeTruthy();
    expect(renamed?.when.items[0].path).toBe('gamestate.triggerRuntime.firedCounts.new');
    expect(renamed?.effects[0].text).toContain('firedCounts.new');
    expect(other?.when.trigger_id).toBe('new');
    expect(useTriggerWorkspace.getState().cond[0].params.trigger_id).toBe('new');
  });

  it('切换「修改」项时，其余 patch 参数恢复 unchanged，提交不再要求填写旧项', () => {
    setMap([]);
    useTriggerWorkspace.getState().startNewTrigger(null, 'trigger_x');
    const store = useTriggerWorkspace.getState();
    store.addNode('condition', 'turn_start', 'cond');
    store.addNode('effect', 'update_force', 'eff');
    const node = useTriggerWorkspace.getState().eff[0];

    useTriggerWorkspace.getState().updateParam(node.uid, 'force', '1');
    // 先选中「旗帜」并把它的值清空成空串（哨兵下拉选“值”），再切回「名称」
    useTriggerWorkspace.getState().setPatchKey(node.uid, 'flag');
    useTriggerWorkspace.getState().updateParam(node.uid, 'flag', '');
    expect(useTriggerWorkspace.getState().eff[0].params.flag).toBe('');

    useTriggerWorkspace.getState().setPatchKey(node.uid, 'name');
    useTriggerWorkspace.getState().updateParam(node.uid, 'name', '新势力名');
    expect(useTriggerWorkspace.getState().eff[0].params.flag).toBe('unchanged');
    expect(useTriggerWorkspace.getState().eff[0].patchKey).toBe('name');

    expect(useTriggerWorkspace.getState().submit()).toBe(true);
    const map = useEditorStore.getState().map as {
      triggers?: Array<{ id: string; effects: Array<Record<string, any>> }>;
    };
    const effect = map.triggers?.find((t) => t.id === 'trigger_x')?.effects[0];
    expect(effect?.patch).toEqual({
      name: '新势力名',
      flag: 'unchanged',
      team: 'unchanged',
      points: 'unchanged',
      computer: 'unchanged',
    });
  });

  it('切换「修改」项时，旧项上的值组件转入游离值区而不是被删掉', () => {
    setMap([]);
    useTriggerWorkspace.getState().startNewTrigger(null, 'trigger_p');
    useTriggerWorkspace.getState().addNode('condition', 'turn_start', 'cond');
    useTriggerWorkspace.getState().addNode('effect', 'update_force', 'eff');
    const store = useTriggerWorkspace.getState();
    const uid = store.eff[0].uid;
    store.updateParam(uid, 'force', '1');
    store.setPatchKey(uid, 'points');
    store.setNodeRef(uid, 'points', { mode: 'state', path: 'gamestate.turn' });

    store.setPatchKey(uid, 'flag');

    const state = useTriggerWorkspace.getState();
    expect(state.eff[0].patchKey).toBe('flag');
    expect(state.eff[0].params.points).toBe('unchanged');
    expect(state.eff[0].refs?.points).toBeUndefined();
    expect(state.freeValues).toHaveLength(1);
    expect(state.freeValues[0]).toMatchObject({ mode: 'state', path: 'gamestate.turn' });
  });

  it('「任意」值组件提交后写成参数的字面量 any，不进入 refs', () => {
    setMap([]);
    useTriggerWorkspace.getState().startNewTrigger(null, 'trigger_y');
    useTriggerWorkspace.getState().addNode('condition', 'force_gone', 'cond');
    useTriggerWorkspace.getState().addNode('effect', 'end_game', 'eff');
    const store = useTriggerWorkspace.getState();
    const condUid = store.cond[0].uid;
    store.updateParam(store.eff[0].uid, 'winning_team', '1');

    // 顶部「值 → 任意」建出的组件拖进参数槽
    store.setNodeRef(condUid, 'force', { mode: 'any' });
    expect(store.submit()).toBe(true);

    const map = useEditorStore.getState().map as {
      triggers?: Array<{ id: string; when: Record<string, any> }>;
    };
    const when = map.triggers?.find((t) => t.id === 'trigger_y')?.when;
    expect(when?.force).toBe('any');
    expect(when?.refs).toBeUndefined();
  });

  it('值组件的路径参数（地块）随值组件一起写进 refs.args', () => {
    setMap([]);
    useTriggerWorkspace.getState().startNewTrigger(null, 'trigger_z');
    useTriggerWorkspace.getState().addNode('condition', 'turn_start', 'cond');
    useTriggerWorkspace.getState().addNode('effect', 'spawn_soldier', 'eff');
    const store = useTriggerWorkspace.getState();
    const uid = store.eff[0].uid;
    store.updateParam(uid, 'tile', '1');
    store.updateParam(uid, 'force', '1');
    store.setNodeRef(uid, 'strength', {
      mode: 'state',
      path: 'gamestate.tiles.{tile}.soldier.strength',
      args: { tile: 21 },
    });
    expect(store.submit()).toBe(true);

    const map = useEditorStore.getState().map as {
      triggers?: Array<{ id: string; effects: Array<Record<string, any>> }>;
    };
    const effect = map.triggers?.find((t) => t.id === 'trigger_z')?.effects[0];
    expect(effect?.strength).toBeUndefined();
    expect(effect?.refs.strength.gamestate).toBe('gamestate.tiles.{tile}.soldier.strength');
    expect(effect?.refs.strength.args).toEqual({ tile: 21 });
  });

  it('条件列表值的预期值组件压平成 value_ref；参数非具体值时拒绝', () => {
    const dsl = ValueModel.assertToDsl({
      mode: 'assert',
      path: 'gamestate.tiles.{tile}.terrain',
      cmp: '=',
      args: { tile: { mode: 'any' } },
      value: 0,
      valueComp: { mode: 'state', path: 'gamestate.forces.{seat}.points', args: { seat: 2 } },
    }) as { assert: Record<string, unknown> };
    expect(dsl.assert.value_ref).toBe('gamestate.forces.2.points');
    expect(dsl.assert.value).toBeUndefined();

    expect(() =>
      ValueModel.assertToDsl({
        mode: 'assert',
        path: 'gamestate.tiles.{tile}.terrain',
        cmp: '=',
        args: { tile: { mode: 'any' } },
        value: 0,
        valueComp: {
          mode: 'state',
          path: 'gamestate.tiles.{tile}.soldier.strength',
          args: { tile: { mode: 'any' } },
        },
      }),
    ).toThrow();
  });

  it('游离值组件可以原地复制一份', () => {
    setMap([]);
    useTriggerWorkspace.getState().startNewTrigger(null, 'trigger_c');
    const store = useTriggerWorkspace.getState();
    store.addFreeValue({ mode: 'state', path: 'gamestate.turn' });
    store.duplicateFreeValue(0);
    const s = useTriggerWorkspace.getState();
    expect(s.freeValues).toHaveLength(2);
    expect(s.freeValues[1]).toEqual({ mode: 'state', path: 'gamestate.turn' });
    expect(s.freeValues[1]).not.toBe(s.freeValues[0]);
  });

  it('提交失败会带上出错组件的 cid，供 UI 定位高亮', () => {
    setMap([]);
    useTriggerWorkspace.getState().startNewTrigger(null, 'trigger_err');
    const store = useTriggerWorkspace.getState();
    store.addNode('condition', 'turn_start', 'cond');
    store.addNode('effect', 'spawn_soldier', 'eff');
    // 不填地块/势力/兵力，直接提交
    expect(store.submit()).toBe(false);
    const s = useTriggerWorkspace.getState();
    expect(s.errorCid).toBe(s.eff[0].cid);
    expect(s.hint).toContain(`[${s.eff[0].cid}]`);
  });

  it('数字变量的值可以用值组件，提交写成 init_ref', () => {
    setMap([]);
    useTriggerWorkspace.getState().startNewTrigger(null, 'trigger_var');
    const store = useTriggerWorkspace.getState();
    store.addNode('condition', 'turn_start', 'cond');
    store.addNode('effect', 'declare', 'eff');
    const uid = store.eff[0].uid;
    store.updateParam(uid, 'var_id', 'v1');
    store.setNodeRef(uid, 'init', { mode: 'state', path: 'gamestate.turn' });
    expect(store.submit()).toBe(true);

    const map = useEditorStore.getState().map as {
      triggers?: Array<{ id: string; effects: Array<Record<string, any>> }>;
    };
    const effect = map.triggers?.find((t) => t.id === 'trigger_var')?.effects[0];
    expect(effect?.init_ref).toBe('gamestate.turn');
    expect(effect?.init).toBeUndefined();
    expect(effect?.refs).toBeUndefined();
  });

  it('复制组件会生成新 uid/cid，并给 id 参数追加后缀、重映射 cid 引用', () => {
    setMap([
      {
        id: 'other',
        when: {
          op: 'and',
          items: [
            { op: 'trigger_fired', trigger_id: 'target', cid: 'c1' },
            { op: 'tile_owner_changed', tile: '0', from: '1', to: '2', cid: 'c2' },
          ],
        },
        effects: [],
      },
    ]);
    useTriggerWorkspace.getState().startEditTrigger('other');
    const before = useTriggerWorkspace.getState().cond[0];
    const originalUid = before.uid;
    const originalCid = before.cid;

    useTriggerWorkspace.getState().copyNode(originalUid);
    const list = useTriggerWorkspace.getState().cond;
    expect(list).toHaveLength(2);
    const copy = list[1];
    expect(copy.uid).not.toBe(originalUid);
    expect(copy.cid).not.toBe(originalCid);
    expect(copy.children[0].params.trigger_id).toBe('target1');
  });

  it('if 分支支持 then/else 拖放，删除时两侧子组件回到游离区', () => {
    setMap([]);
    const store = useTriggerWorkspace.getState();
    store.startNewTrigger(null);
    store.addNode('condition', 'if', 'cond');
    const ifNode = useTriggerWorkspace.getState().cond[0];
    expect(ifNode.elseChildren).toEqual([]);

    store.addNode('condition', 'turn_start', 'ifThen', ifNode.uid);
    const withThen = useTriggerWorkspace.getState().cond[0];
    expect(withThen.children).toHaveLength(1);
    const child = withThen.children[0];

    store.moveNode(child.uid, 'ifElse', 0, ifNode.uid);
    const moved = useTriggerWorkspace.getState().cond[0];
    expect(moved.children).toHaveLength(0);
    expect(moved.elseChildren).toHaveLength(1);

    store.removeNode(ifNode.uid);
    expect(useTriggerWorkspace.getState().free.some((node) => node.uid === child.uid)).toBe(true);
  });
});
