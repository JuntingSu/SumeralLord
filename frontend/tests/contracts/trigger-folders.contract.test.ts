import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createTriggerFolders } from '../../src/editor/legacy/trigger-folders';

const fixturePath = fileURLToPath(new URL('../fixtures/trigger-folders.json', import.meta.url));
const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8')) as Record<string, unknown>;

function env() {
  const state = {
    folders: [] as Array<Record<string, unknown>>,
    folderTriggers: {} as Record<string, string[]>,
    folderMapId: null,
    editing: null,
    cond: [],
    eff: [],
    free: [],
    freeValues: [],
    pick: null,
  };
  const map = { row: 5, column: 5, player_list: [], triggers: [] as Array<{ id: string }>, editor_meta: undefined };
  const folders = createTriggerFolders({
    getState: () => state,
    getMap: () => map,
    getMapId: () => 'map_1',
  });
  return { state, map, folders };
}

describe('触发器文件夹结构契约', () => {
  it('fixture 树 parse → sanitize → build 后结构不变', () => {
    const { state, folders } = env();
    const valid = new Set(['trigger_01', 'trigger_02', 'trigger_03']);
    const parsed = folders.parseFolderMeta([fixture], valid) as {
      folders: Array<Record<string, unknown>>;
      folderTriggers: Record<string, string[]>;
    };
    state.folders = parsed.folders;
    state.folderTriggers = parsed.folderTriggers;
    folders.sanitizeFolders(valid);
    const tree = folders.buildEditorTree(null) as Array<Record<string, unknown>>;
    expect(tree).toEqual([fixture]);
  });

  it('排序按子文件夹优先、文件夹内顺序', () => {
    const { state, map, folders } = env();
    const root = folders.createFolder(null, '根');
    const child = folders.createFolder(root.id, '子');
    state.folderTriggers[root.id] = ['t3'];
    state.folderTriggers[child.id] = ['t1', 't2'];
    map.triggers = [{ id: 't1' }, { id: 't2' }, { id: 't3' }];
    folders.orderMapTriggers(map);
    expect(map.triggers.map((t) => t.id)).toEqual(['t1', 't2', 't3']);
  });

  it('editor_meta 形状固定', () => {
    const { map, folders } = env();
    const root = folders.createFolder(null, '根');
    folders.assignTriggerToFolder('t1', root.id);
    map.triggers = [{ id: 't1' }];
    folders.syncEditorMetaToMap();
    const meta = map.editor_meta as { version: number; trigger_tree: unknown[] };
    expect(meta.version).toBe(1);
    expect(Array.isArray(meta.trigger_tree)).toBe(true);
    expect(Object.keys(meta).sort()).toEqual(['trigger_tree', 'version']);
  });
});
