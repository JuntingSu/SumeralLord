// 触发器草稿模型：DSL → 编辑节点、文本/变量 id 收集、节点查找。
// 依赖由宿主注入，不直接访问 DOM，便于单测。
import ValueEditor from './valueeditor.js';
import StatePaths from './statepaths.js';
import { defOf, defOfOp } from './catalog.js';

export function createTriggerModel({
  getState,
  getMap,
  nextUid,
  nextCid,
  registerCid,
  patchParamsOf,
  patchDefaultValue,
  specialPathComponent,
}) {
  function newNode(op, kind) {
    const def = defOf(kind, op);
    const node = { uid: nextUid(), cid: nextCid(), kind, op, params: {}, children: [] };
    if (def?.branches) node.elseChildren = [];
    if (def) {
      for (const p of def.params || []) node.params[p.key] = p.def ?? '';
    }
    if (
      (op === 'show_text' || op === 'show_choice_text') &&
      !node.params.text_id
    ) {
      node.params.text_id = nextTextId();
    }
    // 记录进入编辑时的文本 id；提交时用于识别改名并同步引用
    if (op === 'show_text' || op === 'show_choice_text') {
      node.textIdOrigin = String(node.params.text_id ?? '');
    }
    if (op === 'show_choice_text') node.choiceOptions = [''];
    if (op === 'set_turn_order' && !node.params.order) {
      const map = getMap();
      const seats = (map?.player_list || []).map((p) => p.seat).sort((a, b) => a - b);
      node.params.order = seats.join(', ');
    }
    const patchParams = patchParamsOf(def);
    if (patchParams.length) {
      node.patchKey = patchParams[0].key;
      node.params[node.patchKey] = patchDefaultValue(patchParams[0]);
    }
    return node;
  }

  /** 编号：小于 100 补两位，否则三位 */
  function padSeq(n) {
    return n >= 100 ? String(n) : String(n).padStart(2, '0');
  }

  function nextTriggerId() {
    const map = getMap();
    const used = new Set((map?.triggers || []).map((t) => t.id));
    if (getState().editing?.isNew) used.add(getState().editing.id);
    let n = (map?.triggers?.length ?? 0) + 1;
    let id = '';
    do {
      id = `trigger_${padSeq(n)}`;
      n++;
    } while (used.has(id));
    return id;
  }

  function collectTextIds() {
    const out = new Set();
    const map = getMap();
    for (const t of map?.triggers || []) {
      for (const e of t.effects || []) {
        if (
          e &&
          (e.op === 'show_text' || e.op === 'show_choice_text' || e.op === 'hide_text') &&
          e.text_id
        ) {
          out.add(String(e.text_id));
        }
      }
    }
    const walk = (list) => {
      for (const n of list) {
        if (
          (n.op === 'show_text' || n.op === 'show_choice_text' || n.op === 'hide_text') &&
          n.params?.text_id
        ) {
          out.add(String(n.params.text_id));
        }
        if (n.children) walk(n.children);
        if (n.elseChildren) walk(n.elseChildren);
      }
    };
    walk(getState().cond);
    walk(getState().eff);
    walk(getState().free);
    return out;
  }

  /** 已声明的数字变量 id（declare 效果） */
  function collectVarIds() {
    const out = new Set();
    const map = getMap();
    const editingId = getState().editing?.id;
    for (const t of map?.triggers || []) {
      if (editingId && t.id === editingId) continue; // 当前编辑中的触发器以编辑区为准
      for (const e of t.effects || []) {
        if (e && e.op === 'declare' && e.var_id) out.add(String(e.var_id));
      }
    }
    const walk = (list) => {
      for (const n of list) {
        if (n.op === 'declare' && n.params?.var_id) out.add(String(n.params.var_id));
        if (n.children) walk(n.children);
        if (n.elseChildren) walk(n.elseChildren);
      }
    };
    walk(getState().cond);
    walk(getState().eff);
    walk(getState().free);
    return out;
  }

  function nextTextId() {
    const used = collectTextIds();
    let n = 1;
    let id = '';
    do {
      id = `text_${padSeq(n)}`;
      n++;
    } while (used.has(id));
    return id;
  }

  /** 查找某个 text_id 已有的显示文本定义（排除当前组件自身） */
  function findTextDefinition(textId, excludeNode) {
    const id = String(textId ?? '').trim();
    if (!id) return null;
    // 组件原本就使用这个 id：它本身就是一个定义，保持内容可编辑
    if (excludeNode && String(excludeNode.textIdOrigin ?? '').trim() === id) return null;
    const map = getMap();
    const editingId = getState().editing?.id;
    // 其他触发器里已提交的文本定义
    for (const t of map?.triggers || []) {
      if (editingId && t.id === editingId) continue; // 当前编辑中的触发器以编辑区为准
      for (const e of t.effects || []) {
        if (e && e.op === 'show_text' && String(e.text_id ?? '').trim() === id) {
          return {
            text: String(e.text ?? ''),
            placement: encodePlacement(e.placement),
          };
        }
      }
    }
    // 编辑区里其他同 id 的组件
    const candidates = getState().eff.filter(
      (n) => n !== excludeNode && n.op === 'show_text' && String(n.params?.text_id ?? '').trim() === id,
    );
    const canonical =
      candidates.find((n) => String(n.textIdOrigin ?? '').trim() === id) || candidates[0];
    if (!canonical) return null;
    return {
      text: String(canonical.params?.text ?? ''),
      placement: String(canonical.params?.placement ?? ''),
    };
  }

  /** 查找某个 text_id 已有的选项文本定义（排除当前组件自身） */
  function findChoiceTextDefinition(textId, excludeNode) {
    const id = String(textId ?? '').trim();
    if (!id) return null;
    // 选项文本组件原本就是该 id 的定义：保留自身内容/选项编辑
    if (
      excludeNode &&
      excludeNode.op === 'show_choice_text' &&
      String(excludeNode.textIdOrigin ?? '').trim() === id
    ) {
      return null;
    }
    // 编辑区里的定义优先（未提交的最新内容）
    const candidates = getState().eff.filter(
      (n) => n !== excludeNode && n.op === 'show_choice_text' && String(n.params?.text_id ?? '').trim() === id,
    );
    const canonical =
      candidates.find((n) => String(n.textIdOrigin ?? '').trim() === id) || candidates[0];
    if (canonical) {
      return {
        text: String(canonical.params?.text ?? ''),
        options: (canonical.choiceOptions || []).map((o) => String(o)),
        placement: String(canonical.params?.placement ?? ''),
      };
    }
    const map = getMap();
    const editingId = getState().editing?.id;
    for (const t of map?.triggers || []) {
      if (editingId && t.id === editingId) continue;
      for (const e of t.effects || []) {
        if (e && e.op === 'show_choice_text' && String(e.text_id ?? '').trim() === id) {
          return {
            text: String(e.text ?? ''),
            options: Array.isArray(e.options) ? e.options.map((o) => String(o)) : [],
            placement: encodePlacement(e.placement),
          };
        }
      }
    }
    return null;
  }

  /** 位置参数编码：screen:top-right / tile:12 */
  function encodePlacement(placement) {
    if (!placement) return '';
    if (placement.kind === 'tile') return `tile:${placement.tile}`;
    return `screen:${placement.position || 'top-right'}`;
  }

  /** DSL → 编辑节点 */
  function dslToNode(obj, kind = 'condition') {
    if (!obj || typeof obj !== 'object') return newNode('and', 'condition');
    const def = defOf(kind, obj.op);
    if (!def) return newNode('and', 'condition');
    if (def.branches) {
      const node = newNode(obj.op, kind);
      if (obj.cid) {
        node.cid = String(obj.cid);
        registerCid(obj.cid);
      }
      node.params.test = obj.test === false ? 'false' : 'true';
      if (obj.refs && obj.refs.test && typeof obj.refs.test === 'object') {
        node.refs = { test: ValueEditor.refToComponent(obj.refs.test) };
      }
      const toBranch = (raw) =>
        kind === 'condition'
          ? raw
            ? [dslToNode(raw, 'condition')]
            : []
          : Array.isArray(raw)
            ? raw.map((item) => dslToNode(item, 'effect'))
            : [];
      node.children = toBranch(obj.then);
      node.elseChildren = toBranch(obj.else);
      return node;
    }
    if (def.group) {
      const node = {
        uid: nextUid(),
        cid: obj.cid || nextCid(),
        kind: 'condition',
        op: obj.op,
        params: {},
        children: [],
      };
      if (obj.cid) registerCid(obj.cid);
      if (obj.op === 'not') {
        if (obj.item) node.children = [dslToNode(obj.item, 'condition')];
      } else {
        node.children = (obj.items || []).map((item) => dslToNode(item, 'condition'));
      }
      return node;
    }
    const node = newNode(obj.op, def.kind);
    if (obj.cid) {
      node.cid = obj.cid;
      registerCid(obj.cid);
    }
    for (const p of def.params) {
      let v;
      if (p.patch) v = obj.patch ? obj.patch[p.key] : undefined;
      else if (p.type === 'placement') v = encodePlacement(obj.placement);
      else if (obj.op === 'state_assert' && p.key === 'value' && obj.value === null) v = 'null';
      else if (obj.op === 'state_assert' && p.key === 'cmp') v = obj.cmp ?? '=';
      else if (obj.op === 'state_assert' && p.key === 'value_mode') v = obj.value_ref ? 'gamestate' : 'literal';
      else if (obj.op === 'declare' && p.key === 'init_mode') v = obj.init_ref !== undefined ? 'gamestate' : 'literal';
      else if (obj.op === 'change' && p.key === 'param_mode') v = obj.param_ref !== undefined ? 'gamestate' : 'literal';
      else v = obj[p.key];
      if (Array.isArray(v)) v = v.join(', ');
      // 数据缺项时回落默认值，保证编辑态不出现“空缺”
      node.params[p.key] = v === undefined || v === null || v === ''
        ? (p.type === 'placement' ? (p.def ?? '') : (p.def ?? ''))
        : String(v);
    }
    const patchParams = def.params.filter((p) => p.patch);
    if (patchParams.length) {
      const modified = patchParams.find((p) => String(node.params[p.key]) !== 'unchanged');
      node.patchKey = (modified || patchParams[0]).key;
    }
    if (obj.op === 'state_assert') {
      // 具体路径带动态段时，编辑器统一用模板 + args 表示，便于值组件槽位编辑
      const parsedPath = StatePaths.parse(String(node.params.path || ''));
      if (parsedPath && parsedPath.def.params.length > 0) {
        node.params.path = parsedPath.def.template;
        node.filterArgs = {};
        for (const p of parsedPath.def.params) node.filterArgs[p] = parsedPath.args[p];
      }
    }
    if (obj.op === 'show_text' || obj.op === 'show_choice_text') {
      node.textIdOrigin = String(node.params.text_id ?? '');
    }
    if (obj.op === 'show_choice_text') {
      node.choiceOptions =
        Array.isArray(obj.options) && obj.options.length ? obj.options.map((o) => String(o)) : [''];
    }
    // 断言路径模板的筛选参数：任意 / 条件列表引用 / 前态值（args）
    if (obj.op === 'state_assert' && obj.args && typeof obj.args === 'object') {
      const templateDef = StatePaths.DEFS.find(
        (d) => d.template === obj.path && d.params.length > 0,
      );
      node.filterArgs = {};
      for (const p of templateDef?.params || []) {
        const arg = obj.args[p];
        if (arg === undefined) continue;
        node.filterArgs[p] = ValueEditor.argToComponent(arg);
      }
    }
    // 参数引用：条件列表引用 / gamestate 当前值或前态值
    if (obj.refs && typeof obj.refs === 'object') {
      node.refs = {};
      for (const [key, ref] of Object.entries(obj.refs)) {
        if (!ref || typeof ref !== 'object') continue;
        if (obj.op === 'state_assert') {
          const tdef = StatePaths.DEFS.find(
            (d) => d.template === obj.path && d.params.length > 0,
          );
          if (tdef && tdef.params.includes(key)) {
            node.filterArgs = node.filterArgs || {};
            if (typeof ref.gamestate === 'string') {
              node.filterArgs[key] = {
                mode: 'state',
                path: ref.gamestate,
                at: ref.at === 'before' ? 'before' : 'current',
              };
            }
            continue;
          }
        }
        if (
          typeof ref.ref === 'string' ||
          typeof ref.ref_bool === 'string' ||
          typeof ref.gamestate === 'string' ||
          Array.isArray(ref.list) ||
          (ref.condition && typeof ref.condition === 'object') ||
          ('assert' in ref && ref.assert && typeof ref.assert === 'object')
        ) {
          node.refs[key] = ValueEditor.refToComponent(ref);
        }
      }
    }
    if (node.patchKey && node.refs) {
      const refPatchKey = Object.keys(node.refs).find((key) =>
        def.params.some((p) => p.patch && p.key === key),
      );
      if (refPatchKey) node.patchKey = refPatchKey;
    }
    // 特殊字段（预期值 / 变量初始值 / 变量修改值）的 gamestate 路径
    if (obj.op === 'state_assert' && typeof obj.value_ref === 'string') {
      const comp = specialPathComponent(obj.value_ref);
      if (comp) node.specialValues = { value: comp };
    } else if (obj.op === 'declare' && typeof obj.init_ref === 'string') {
      // 变量初值/修改值统一走值组件槽（refs.init / refs.param）
      const comp = specialPathComponent(obj.init_ref);
      if (comp) {
        node.refs = node.refs || {};
        node.refs.init = comp;
      }
    } else if (obj.op === 'change' && typeof obj.param_ref === 'string') {
      const comp = specialPathComponent(obj.param_ref);
      if (comp) {
        node.refs = node.refs || {};
        node.refs.param = comp;
      }
    }
    return node;
  }

  function walk(list, fn) {
    for (let i = 0; i < list.length; i++) {
      if (fn(list[i], list, i)) return true;
      if (list[i].children && list[i].children.length && walk(list[i].children, fn)) return true;
      if (list[i].elseChildren && list[i].elseChildren.length && walk(list[i].elseChildren, fn)) {
        return true;
      }
    }
    return false;
  }
  function findEntry(uid) {
    let found = null;
    const roots = [getState().cond, getState().eff, getState().free, getState().inline || []];
    for (const list of roots) {
      walk(list, (node, l, i) => {
        if (node.uid === uid) {
          found = { node, list: l, index: i };
          return true;
        }
        return false;
      });
      if (found) break;
    }
    return found;
  }
  function isAncestor(uid, node) {
    if (!node || node.uid === uid) return false;
    let hit = false;
    walk([node], (n) => {
      if (n.uid === uid) { hit = true; return true; }
      return false;
    });
    return hit;
  }

  return {
    newNode,
    padSeq,
    nextTriggerId,
    collectTextIds,
    collectVarIds,
    nextTextId,
    findTextDefinition,
    findChoiceTextDefinition,
    encodePlacement,
    dslToNode,
    walk,
    findEntry,
    isAncestor,
  };
}
