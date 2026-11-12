// 触发器文件夹模型：editor_meta.trigger_tree 的解析/修复/序列化与排序。
// 从 legacy/trigger-folders.js 迁入；只依赖门面状态，不触碰 React。
import type { EditorMeta, MapFileData, TriggerTreeNode } from '@dl/shared';

export interface FolderModel {
  id: string;
  name: string;
  collapsed: boolean;
  parentId: string | null;
}

export interface TriggerFolderState {
  folders: FolderModel[];
  folderTriggers: Record<string, string[]>;
  folderMapId: string | null;
  editing: { id: string; isNew?: boolean } | null;
}

export interface TriggerFolderDeps {
  getState(): TriggerFolderState;
  getMap(): MapFileData | null;
  getMapId(): string | null;
}

export interface TriggerFolders {
  nextFolderId(): string;
  uniqueFolderName(): string;
  createFolder(parentId?: string | null, name?: string | null): FolderModel;
  expandFolderAncestors(folderId: string): void;
  rootFolderList(): FolderModel[];
  folderPath(folder: FolderModel): string;
  parseFolderMeta(
    raw: unknown,
    validTriggers: Set<string>,
  ): { folders: FolderModel[]; folderTriggers: Record<string, string[]> };
  loadFolderMeta(map: MapFileData, validTriggers: Set<string>): void;
  sanitizeFolders(validTriggers: Set<string>): void;
  buildEditorTree(parentId?: string | null): TriggerTreeNode[];
  syncEditorMetaToMap(): void;
  folderOfTrigger(id: string): FolderModel | null;
  defaultTargetFolder(): string | null;
  assignTriggerToFolder(triggerId: string, folderId: string): void;
  removeTriggerFromFolders(triggerId: string): void;
  renameTriggerInFolders(oldId: string, newId: string): void;
  flattenTriggerIds(parentId?: string | null, out?: string[]): string[];
  orderMapTriggers(map: MapFileData): void;
}

export function createTriggerFolders({ getState, getMap }: TriggerFolderDeps): TriggerFolders {
  function nextFolderId(): string {
    let n = getState().folders.length + 1;
    const used = new Set(getState().folders.map((f) => f.id));
    while (used.has(`folder_${n}`)) n++;
    return `folder_${n}`;
  }

  function uniqueFolderName(): string {
    const used = new Set(getState().folders.map((f) => f.name));
    let n = getState().folders.length + 1;
    while (used.has(`文件夹 ${n}`)) n++;
    return `文件夹 ${n}`;
  }

  function createFolder(parentId: string | null = null, name: string | null = null): FolderModel {
    const parent = parentId ? getState().folders.find((f) => f.id === parentId) : null;
    const effectiveParent = parent ? parent.id : null;
    const folder: FolderModel = {
      id: nextFolderId(),
      name: name || uniqueFolderName(),
      collapsed: false,
      parentId: effectiveParent,
    };
    getState().folders.push(folder);
    getState().folderTriggers[folder.id] = [];
    if (effectiveParent) expandFolderAncestors(effectiveParent);
    return folder;
  }

  function expandFolderAncestors(folderId: string): void {
    let id: string | null = folderId;
    const seen = new Set<string>();
    while (id && !seen.has(id)) {
      seen.add(id);
      const folder = getState().folders.find((f) => f.id === id);
      if (!folder) break;
      folder.collapsed = false;
      id = folder.parentId;
    }
  }

  function rootFolderList(): FolderModel[] {
    return getState().folders.filter((f) => !f.parentId);
  }

  function folderPath(folder: FolderModel): string {
    const names: string[] = [];
    const seen = new Set<string>();
    let current: FolderModel | undefined = folder;
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      names.unshift(current.name);
      current = current.parentId
        ? getState().folders.find((f) => f.id === current!.parentId)
        : undefined;
    }
    return names.join(' / ');
  }

  /** 从 editor_meta.trigger_tree 还原扁平文件夹模型 */
  function parseFolderMeta(
    raw: unknown,
    validTriggers: Set<string>,
  ): { folders: FolderModel[]; folderTriggers: Record<string, string[]> } {
    const folders: FolderModel[] = [];
    const folderTriggers: Record<string, string[]> = {};
    const usedIds = new Set<string>();
    const seenTriggers = new Set<string>();
    let seq = 1;
    const freshId = () => {
      let id: string;
      do {
        id = `folder_${seq++}`;
      } while (usedIds.has(id));
      return id;
    };
    const walk = (nodes: unknown, parentId: string | null, depth: number): void => {
      if (!Array.isArray(nodes) || depth > 64) return;
      for (const node of nodes as Array<Record<string, unknown>>) {
        if (!node || typeof node !== 'object' || node.type !== 'folder') continue;
        let id = typeof node.id === 'string' && node.id ? node.id : '';
        if (!id || usedIds.has(id)) id = freshId();
        usedIds.add(id);
        folders.push({
          id,
          name: typeof node.name === 'string' && node.name ? node.name : '文件夹',
          collapsed: node.collapsed === true,
          parentId,
        });
        folderTriggers[id] = [];
        walk(node.children, id, depth + 1);
      }
      for (const node of nodes as Array<Record<string, unknown>>) {
        if (!node || typeof node !== 'object' || node.type !== 'trigger') continue;
        if (typeof node.id !== 'string' || !node.id) continue;
        if (!validTriggers.has(node.id) || seenTriggers.has(node.id) || parentId === null) continue;
        seenTriggers.add(node.id);
        folderTriggers[parentId].push(node.id);
      }
    };
    walk(raw, null, 0);
    if (!folders.some((f) => !f.parentId)) {
      const id = freshId();
      folders.unshift({ id, name: '文件夹 1', collapsed: false, parentId: null });
      folderTriggers[id] = [];
    }
    return { folders, folderTriggers };
  }

  function loadFolderMeta(map: MapFileData, validTriggers: Set<string>): void {
    const meta = map.editor_meta as EditorMeta | undefined;
    const raw = meta && Array.isArray(meta.trigger_tree) ? meta.trigger_tree : null;
    if (raw) {
      const parsed = parseFolderMeta(raw, validTriggers);
      getState().folders = parsed.folders;
      getState().folderTriggers = parsed.folderTriggers;
    } else {
      getState().folders = [];
      getState().folderTriggers = {};
      createFolder(null, '文件夹 1');
    }
  }

  /** 校验父子关系、去重触发器并补齐缺失项 */
  function sanitizeFolders(validTriggers: Set<string>): void {
    if (!getState().folders.length) createFolder(null, '文件夹 1');
    for (const folder of getState().folders) {
      if (!folder.parentId) folder.parentId = null;
    }
    const byId = new Map(getState().folders.map((f) => [f.id, f]));
    // 父节点失效 → 提升为一级文件夹
    for (const folder of getState().folders) {
      if (folder.parentId && !byId.has(folder.parentId)) folder.parentId = null;
    }
    // 断开环
    for (const folder of getState().folders) {
      let parentId = folder.parentId;
      const seen = new Set([folder.id]);
      while (parentId) {
        if (seen.has(parentId)) {
          folder.parentId = null;
          break;
        }
        seen.add(parentId);
        const parent = byId.get(parentId);
        if (!parent) {
          folder.parentId = null;
          break;
        }
        parentId = parent.parentId;
      }
    }
    // 至少保留一个一级文件夹
    if (!getState().folders.some((f) => !f.parentId)) {
      const first = getState().folders[0];
      if (first) first.parentId = null;
      else createFolder(null, '文件夹 1');
    }
    for (const folder of getState().folders) {
      if (!Array.isArray(getState().folderTriggers[folder.id])) getState().folderTriggers[folder.id] = [];
    }
    // 按树顺序去重、清理无效触发器
    const order: FolderModel[] = [];
    const walk = (parentId: string | null): void => {
      for (const folder of getState().folders.filter((f) => (f.parentId ?? null) === parentId)) {
        order.push(folder);
        walk(folder.id);
      }
    };
    walk(null);
    const seen = new Set<string>();
    for (const folder of order) {
      const next: string[] = [];
      for (const id of getState().folderTriggers[folder.id] || []) {
        if (!validTriggers.has(id) || seen.has(id)) continue;
        seen.add(id);
        next.push(id);
      }
      getState().folderTriggers[folder.id] = next;
    }
    const root = getState().folders.find((f) => !f.parentId);
    if (!root) return;
    for (const id of validTriggers) {
      if (seen.has(id)) continue;
      seen.add(id);
      getState().folderTriggers[root.id].push(id);
    }
  }

  function buildEditorTree(parentId: string | null = null): TriggerTreeNode[] {
    return getState()
      .folders.filter((f) => (f.parentId ?? null) === parentId)
      .map((folder) => ({
        type: 'folder' as const,
        id: folder.id,
        name: folder.name,
        collapsed: !!folder.collapsed,
        children: [
          ...buildEditorTree(folder.id),
          ...(getState().folderTriggers[folder.id] || []).map((id) => ({ type: 'trigger' as const, id })),
        ],
      }));
  }

  function syncEditorMetaToMap(): void {
    const map = getMap();
    if (!map) return;
    const base = map.editor_meta && typeof map.editor_meta === 'object' ? map.editor_meta : {};
    map.editor_meta = {
      ...base,
      version: 1,
      trigger_tree: buildEditorTree(null),
    };
  }

  function folderOfTrigger(id: string): FolderModel | null {
    for (const folder of getState().folders) {
      if ((getState().folderTriggers[folder.id] || []).includes(id)) return folder;
    }
    return null;
  }

  function defaultTargetFolder(): string | null {
    const editing = getState().editing;
    if (editing) {
      const folder = folderOfTrigger(editing.id);
      if (folder) return folder.id;
    }
    return getState().folders.find((f) => !f.parentId)?.id ?? null;
  }

  function assignTriggerToFolder(triggerId: string, folderId: string): void {
    for (const folder of getState().folders) {
      getState().folderTriggers[folder.id] = (getState().folderTriggers[folder.id] || []).filter((id) => id !== triggerId);
    }
    const target =
      getState().folders.find((f) => f.id === folderId) ||
      getState().folders.find((f) => !f.parentId) ||
      getState().folders[0];
    if (target) (getState().folderTriggers[target.id] ??= []).push(triggerId);
  }

  function removeTriggerFromFolders(triggerId: string): void {
    for (const folder of getState().folders) {
      getState().folderTriggers[folder.id] = (getState().folderTriggers[folder.id] || []).filter((id) => id !== triggerId);
    }
  }

  function renameTriggerInFolders(oldId: string, newId: string): void {
    for (const folder of getState().folders) {
      getState().folderTriggers[folder.id] = (getState().folderTriggers[folder.id] || []).map((id) =>
        id === oldId ? newId : id,
      );
    }
  }

  /** 按「子文件夹 → 当前文件夹触发器」深度优先展开 */
  function flattenTriggerIds(parentId: string | null = null, out: string[] = []): string[] {
    for (const folder of getState().folders.filter((f) => (f.parentId ?? null) === parentId)) {
      flattenTriggerIds(folder.id, out);
      for (const id of getState().folderTriggers[folder.id] || []) out.push(id);
    }
    return out;
  }

  function orderMapTriggers(map: MapFileData): void {
    const order = flattenTriggerIds();
    const byId = new Map((map.triggers || []).map((trigger) => [trigger.id, trigger]));
    const next: NonNullable<MapFileData['triggers']> = [];
    for (const id of order) {
      const trigger = byId.get(id);
      if (!trigger) continue;
      next.push(trigger);
      byId.delete(id);
    }
    for (const trigger of map.triggers || []) {
      if (byId.has(trigger.id)) next.push(trigger);
    }
    map.triggers = next;
  }

  return {
    nextFolderId,
    uniqueFolderName,
    createFolder,
    expandFolderAncestors,
    rootFolderList,
    folderPath,
    parseFolderMeta,
    loadFolderMeta,
    sanitizeFolders,
    buildEditorTree,
    syncEditorMetaToMap,
    folderOfTrigger,
    defaultTargetFolder,
    assignTriggerToFolder,
    removeTriggerFromFolders,
    renameTriggerInFolders,
    flattenTriggerIds,
    orderMapTriggers,
  };
}
