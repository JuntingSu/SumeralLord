// 触发器文件夹模型：editor_meta.trigger_tree 的解析/修复/序列化与排序。
// UI 副作用（renderManager/toast/confirm/commit）仍保留在 scripteditor.js。
export function createTriggerFolders({ getState, getMap, getMapId }) {
  function nextFolderId() {
    let n = getState().folders.length + 1;
    const used = new Set(getState().folders.map((f) => f.id));
    while (used.has(`folder_${n}`)) n++;
    return `folder_${n}`;
  }

  function uniqueFolderName() {
    const used = new Set(getState().folders.map((f) => f.name));
    let n = getState().folders.length + 1;
    while (used.has(`文件夹 ${n}`)) n++;
    return `文件夹 ${n}`;
  }

  function createFolder(parentId = null, name = null) {
    const parent = parentId ? getState().folders.find((f) => f.id === parentId) : null;
    const effectiveParent = parent ? parent.id : null;
    const folder = {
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

  function expandFolderAncestors(folderId) {
    let id = folderId;
    const seen = new Set();
    while (id && !seen.has(id)) {
      seen.add(id);
      const folder = getState().folders.find((f) => f.id === id);
      if (!folder) break;
      folder.collapsed = false;
      id = folder.parentId;
    }
  }

  function rootFolderList() {
    return getState().folders.filter((f) => !f.parentId);
  }

  function folderPath(folder) {
    const names = [];
    const seen = new Set();
    let current = folder;
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      names.unshift(current.name);
      current = current.parentId
        ? getState().folders.find((f) => f.id === current.parentId)
        : null;
    }
    return names.join(' / ');
  }

  /** 从 editor_meta.trigger_tree 还原扁平文件夹模型 */
  function parseFolderMeta(raw, validTriggers) {
    const folders = [];
    const folderTriggers = {};
    const usedIds = new Set();
    const seenTriggers = new Set();
    let seq = 1;
    const freshId = () => {
      let id;
      do {
        id = `folder_${seq++}`;
      } while (usedIds.has(id));
      return id;
    };
    const walk = (nodes, parentId, depth) => {
      if (!Array.isArray(nodes) || depth > 64) return;
      for (const node of nodes) {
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
      for (const node of nodes) {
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

  function loadFolderMeta(map, validTriggers) {
    const meta = map.editor_meta && typeof map.editor_meta === 'object' ? map.editor_meta : null;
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
  function sanitizeFolders(validTriggers) {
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
    const order = [];
    const walk = (parentId) => {
      for (const folder of getState().folders.filter((f) => (f.parentId ?? null) === parentId)) {
        order.push(folder);
        walk(folder.id);
      }
    };
    walk(null);
    const seen = new Set();
    for (const folder of order) {
      const next = [];
      for (const id of getState().folderTriggers[folder.id] || []) {
        if (!validTriggers.has(id) || seen.has(id)) continue;
        seen.add(id);
        next.push(id);
      }
      getState().folderTriggers[folder.id] = next;
    }
    const root = getState().folders.find((f) => !f.parentId);
    for (const id of validTriggers) {
      if (seen.has(id)) continue;
      seen.add(id);
      getState().folderTriggers[root.id].push(id);
    }
  }

  function buildEditorTree(parentId = null) {
    return getState().folders
      .filter((f) => (f.parentId ?? null) === parentId)
      .map((folder) => ({
        type: 'folder',
        id: folder.id,
        name: folder.name,
        collapsed: !!folder.collapsed,
        children: [
          ...buildEditorTree(folder.id),
          ...(getState().folderTriggers[folder.id] || []).map((id) => ({ type: 'trigger', id })),
        ],
      }));
  }

  function syncEditorMetaToMap() {
    const map = getMap();
    if (!map) return;
    const base =
      map.editor_meta && typeof map.editor_meta === 'object' ? map.editor_meta : {};
    map.editor_meta = {
      ...base,
      version: 1,
      trigger_tree: buildEditorTree(null),
    };
  }

  /** 保证每个触发器都有文件夹；切换地图时从 editor_meta 还原层级 */
  function ensureFolders(map) {
    const mapId = getMapId();
    const switched = getState().folderMapId !== mapId;
    if (switched) {
      getState().folderMapId = mapId;
      // 切换地图时不保留上一张图的编辑草稿/编辑态
      getState().editing = null;
      getState().cond = [];
      getState().eff = [];
      getState().free = [];
      getState().freeValues = [];
      getState().pick = null;
    }
    const valid = new Set((map.triggers || []).map((t) => t.id));
    if (getState().editing?.isNew) valid.add(getState().editing.id);
    if (switched) loadFolderMeta(map, valid);
    sanitizeFolders(valid);
    syncEditorMetaToMap();
  }

  function folderOfTrigger(id) {
    for (const folder of getState().folders) {
      if ((getState().folderTriggers[folder.id] || []).includes(id)) return folder;
    }
    return null;
  }

  function defaultTargetFolder() {
    if (getState().editing) {
      const folder = folderOfTrigger(getState().editing.id);
      if (folder) return folder.id;
    }
    return getState().folders.find((f) => !f.parentId)?.id ?? null;
  }

  function assignTriggerToFolder(triggerId, folderId) {
    for (const folder of getState().folders) {
      getState().folderTriggers[folder.id] = (getState().folderTriggers[folder.id] || []).filter((id) => id !== triggerId);
    }
    const target =
      getState().folders.find((f) => f.id === folderId) ||
      getState().folders.find((f) => !f.parentId) ||
      getState().folders[0];
    if (target) (getState().folderTriggers[target.id] ??= []).push(triggerId);
  }

  function removeTriggerFromFolders(triggerId) {
    for (const folder of getState().folders) {
      getState().folderTriggers[folder.id] = (getState().folderTriggers[folder.id] || []).filter((id) => id !== triggerId);
    }
  }

  function renameTriggerInFolders(oldId, newId) {
    for (const folder of getState().folders) {
      getState().folderTriggers[folder.id] = (getState().folderTriggers[folder.id] || []).map((id) =>
        id === oldId ? newId : id,
      );
    }
  }

  /** 按「文件夹顺序 + 文件夹内顺序」重排地图触发器数组 */
  /** 按「子文件夹 → 当前文件夹触发器」深度优先展开 */
  function flattenTriggerIds(parentId = null, out = []) {
    for (const folder of getState().folders.filter((f) => (f.parentId ?? null) === parentId)) {
      flattenTriggerIds(folder.id, out);
      for (const id of getState().folderTriggers[folder.id] || []) out.push(id);
    }
    return out;
  }

  function orderMapTriggers(m) {
    const order = flattenTriggerIds();
    const byId = new Map((m.triggers || []).map((t) => [t.id, t]));
    const next = [];
    for (const id of order) {
      const trigger = byId.get(id);
      if (!trigger) continue;
      next.push(trigger);
      byId.delete(id);
    }
    for (const trigger of m.triggers || []) {
      if (byId.has(trigger.id)) next.push(trigger);
    }
    m.triggers = next;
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
    ensureFolders,
    folderOfTrigger,
    defaultTargetFolder,
    assignTriggerToFolder,
    removeTriggerFromFolders,
    renameTriggerInFolders,
    flattenTriggerIds,
    orderMapTriggers,
  };
}
