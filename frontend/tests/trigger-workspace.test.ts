import { beforeEach, describe, expect, it } from 'vitest';
import { createDefaultMap } from '../src/editor/core/map';
import { useEditorStore } from '../src/editor/store/editorStore';
import { useTriggerWorkspace } from '../src/editor/trigger/workspace-store';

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
});
