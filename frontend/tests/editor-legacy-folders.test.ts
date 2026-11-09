import { describe, expect, it } from 'vitest';
import { createTriggerFolders } from '../src/editor/legacy/trigger-folders';

interface Folder {
  id: string;
  name: string;
  collapsed: boolean;
  parentId: string | null;
}

function makeEnv() {
  const state = {
    folders: [] as Folder[],
    folderTriggers: {} as Record<string, string[]>,
    folderMapId: null as string | null,
    editing: null as null | { id: string; isNew?: boolean },
    cond: [],
    eff: [],
    free: [],
    freeValues: [],
    pick: null,
  };
  const map = {
    row: 5,
    column: 5,
    player_list: [],
    triggers: [] as Array<{ id: string }>,
    editor_meta: undefined as unknown,
  };
  const folders = createTriggerFolders({
    getState: () => state,
    getMap: () => map,
    getMapId: () => 'map_1',
  });
  return { state, map, folders };
}

describe('legacy 触发器文件夹模型', () => {
  it('createFolder 生成唯一 id/名称并修正父级', () => {
    const { state, folders } = makeEnv();
    const a = folders.createFolder(null, '文件夹 1');
    const b = folders.createFolder('missing', null);
    const c = folders.createFolder(a.id, null);
    expect(a.id).toBe('folder_1');
    expect(b.parentId).toBeNull();
    expect(c.parentId).toBe(a.id);
    expect(state.folders).toHaveLength(3);
    expect(new Set(state.folders.map((f) => f.id)).size).toBe(3);
  });

  it('parseFolderMeta 丢弃非法触发器并去重', () => {
    const { folders } = makeEnv();
    const model = folders.parseFolderMeta(
      [
        {
          type: 'folder',
          id: 'folder_1',
          name: '根',
          children: [
            { type: 'trigger', id: 't1' },
            { type: 'trigger', id: 't1' },
            { type: 'trigger', id: 'missing' },
            { type: 'folder', id: 'folder_1', name: '重复 id', children: [{ type: 'trigger', id: 't2' }] },
          ],
        },
      ],
      new Set(['t1', 't2']),
    ) as { folders: Folder[]; folderTriggers: Record<string, string[]> };
    expect(model.folders.filter((f) => !f.parentId)).toHaveLength(1);
    expect(new Set(model.folders.map((f) => f.id)).size).toBe(model.folders.length);
    expect(Object.values(model.folderTriggers).flat().sort()).toEqual(['t1', 't2']);
  });

  it('sanitize 补齐缺失触发器 / 断环 / 保证根文件夹', () => {
    const { state, folders } = makeEnv();
    state.folders = [
      { id: 'a', name: 'A', collapsed: false, parentId: 'b' },
      { id: 'b', name: 'B', collapsed: false, parentId: 'a' },
    ];
    state.folderTriggers = { a: ['t1'], b: [] };
    folders.sanitizeFolders(new Set(['t1', 't2']));
    expect(state.folders.some((f) => !f.parentId)).toBe(true);
    expect(Object.values(state.folderTriggers).flat().sort()).toEqual(['t1', 't2']);
  });

  it('buildEditorTree / syncEditorMetaToMap 写回旧形状', () => {
    const { state, map, folders } = makeEnv();
    const a = folders.createFolder(null, '文件夹 1');
    state.folderTriggers[a.id] = ['t1'];
    map.triggers = [{ id: 't1' }];
    folders.syncEditorMetaToMap();
    const meta = map.editor_meta as { version: number; trigger_tree: unknown[] };
    expect(meta.version).toBe(1);
    expect(JSON.stringify(meta.trigger_tree)).toContain('"type":"trigger"');
    const tree = folders.buildEditorTree() as Array<{ type: string }>;
    expect(tree[0].type).toBe('folder');
  });

  it('ensureFolders 把缺失触发器放进根文件夹', () => {
    const { state, map, folders } = makeEnv();
    map.triggers = [{ id: 't1' }, { id: 't2' }];
    folders.ensureFolders(map);
    expect(Object.values(state.folderTriggers).flat().sort()).toEqual(['t1', 't2']);
    expect(map.editor_meta).toBeTruthy();
  });

  it('orderMapTriggers 按文件夹 DFS 重排', () => {
    const { state, map, folders } = makeEnv();
    const root = folders.createFolder(null, '根');
    const child = folders.createFolder(root.id, '子');
    state.folderTriggers[root.id] = ['t3'];
    state.folderTriggers[child.id] = ['t1', 't2'];
    map.triggers = [{ id: 't1' }, { id: 't2' }, { id: 't3' }];
    folders.orderMapTriggers(map);
    expect(map.triggers.map((t) => t.id)).toEqual(['t1', 't2', 't3']);
  });

  it('assign / remove / rename 同步 folderTriggers', () => {
    const { state, folders } = makeEnv();
    const a = folders.createFolder(null, 'A');
    const b = folders.createFolder(null, 'B');
    folders.assignTriggerToFolder('t1', a.id);
    expect(state.folderTriggers[a.id]).toEqual(['t1']);
    folders.assignTriggerToFolder('t1', b.id);
    expect(state.folderTriggers[a.id]).toEqual([]);
    expect(state.folderTriggers[b.id]).toEqual(['t1']);
    folders.renameTriggerInFolders('t1', 't9');
    expect(state.folderTriggers[b.id]).toEqual(['t9']);
    folders.removeTriggerFromFolders('t9');
    expect(state.folderTriggers[b.id]).toEqual([]);
  });
});
