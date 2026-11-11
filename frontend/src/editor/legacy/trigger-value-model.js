// 值组件纯模型：DSL ↔ 编辑器组件树、类型门禁、默认值。
// DOM 渲染/配置浮层保留在 valueeditor.js。
const MODES = new Set(['state', 'before', 'variable', 'condition', 'ref', 'boolRef', 'boolCond', 'list', 'any', 'assert', 'param']);

export const MAX_DEPTH = 5;

export function isComponent(v) {
    return !!v && typeof v === 'object' && typeof v.mode === 'string' && MODES.has(v.mode);
  }

export function modeOf(v) {
    return v && v.mode === 'ref' ? 'condition' : v && v.mode;
  }

export function isLiteral(v) {
    return !isComponent(v);
  }

export function mapValues(obj, fn) {
    const out = {};
    for (const [k, v] of Object.entries(obj || {})) out[k] = fn(v);
    return out;
  }

  // ---------- 模型 → DSL ----------

export function assertToDsl(v) {
    const out = { path: v.path, cmp: v.cmp || '=' };
    if (isComponent(v.valueComp)) {
      if (modeOf(v.valueComp) === 'param') {
        out.value_param = v.valueComp.paramId;
      } else {
        // 预期值用值组件：压平成具体 gamestate 路径（value_ref 只接受字符串路径）
        const ref = concreteStatePath(v.valueComp);
        if (!ref) throw new Error('预期值组件的参数需填具体值（不能是任意/列表）');
        out.value_ref = ref;
      }
    } else if (typeof v.valueRef === 'string' && v.valueRef) out.value_ref = v.valueRef;
    else out.value = v.value;
    out.args = mapValues(v.args || {}, argToDsl);
    return { assert: out };
  }

  /** 值组件 → 具体路径字符串；参数含组件或缺值时返回 null */
export function concreteStatePath(comp) {
    if (!isComponent(comp)) return null;
    const mode = modeOf(comp);
    if (mode === 'variable') {
      return comp.varId ? `gamestate.vars.${comp.varId}` : null;
    }
    if (mode !== 'state') return null;
    const args = comp.args || {};
    let missing = false;
    const path = String(comp.path || '').replace(/\{(\w+)\}/g, (_, key) => {
      const v = args[key];
      if (v === undefined || v === null || v === '' || typeof v === 'object') {
        missing = true;
        return '';
      }
      return String(v);
    });
    return missing || !path ? null : path;
  }

export function argToDsl(v) {
    if (!isComponent(v)) return v;
    const mode = modeOf(v);
    if (mode === 'any') return { any: true };
    if (mode === 'param') return { param: v.paramId };
    if (mode === 'boolRef') return { ref_bool: v.cid };
    if (mode === 'boolCond') return { condition: v.dsl };
    if (mode === 'condition') return { ref: v.cid };
    if (mode === 'assert') return assertToDsl(v);
    if (mode === 'list') return { list: (v.items || []).map(exprToDsl) };
    if (mode === 'variable') return { gamestate: `gamestate.vars.${v.varId}` };
    if (mode === 'state' || mode === 'before') {
      return {
        gamestate: v.path,
        ...(mode === 'before' ? { at: 'before' } : {}),
        ...(v.args && Object.keys(v.args).length ? { args: mapValues(v.args, argToDsl) } : {}),
      };
    }
    return v;
  }

export function exprToDsl(v) {
    return isComponent(v) ? argToDsl(v) : v;
  }

export function refToDsl(v) {
    if (!isComponent(v)) throw new Error('值组件非法');
    const mode = modeOf(v);
    if (mode === 'param') return { param: v.paramId };
    if (mode === 'boolRef') return { ref_bool: v.cid };
    if (mode === 'boolCond') return { condition: v.dsl };
    if (mode === 'condition') return { ref: v.cid };
    if (mode === 'assert') return assertToDsl(v);
    if (mode === 'list') return { list: (v.items || []).map(exprToDsl) };
    if (mode === 'variable') return { gamestate: `gamestate.vars.${v.varId}` };
    if (mode === 'state' || mode === 'before') {
      return {
        gamestate: v.path,
        ...(mode === 'before' ? { at: 'before' } : {}),
        ...(v.args && Object.keys(v.args).length ? { args: mapValues(v.args, argToDsl) } : {}),
      };
    }
    throw new Error('该值组件不能用于参数引用');
  }

  // ---------- DSL → 模型 ----------

export function dslAssertToComponent(a) {
    return {
      mode: 'assert',
      path: a.path,
      cmp: typeof a.cmp === 'string' ? a.cmp : '=',
      value: a.value,
      valueRef: typeof a.value_ref === 'string' ? a.value_ref : undefined,
      args: mapValues(a.args || {}, dslArgToComponent),
    };
  }

export function dslArgToComponent(v) {
    if (!v || typeof v !== 'object') return v;
    if ('any' in v && v.any === true) return { mode: 'any' };
    if ('param' in v && typeof v.param === 'string') return { mode: 'param', paramId: v.param };
    if ('ref_bool' in v && typeof v.ref_bool === 'string') {
      return { mode: 'boolRef', cid: v.ref_bool };
    }
    if ('condition' in v && v.condition && typeof v.condition === 'object') {
      return { mode: 'boolCond', dsl: v.condition };
    }
    if ('ref' in v && typeof v.ref === 'string') return { mode: 'condition', cid: v.ref };
    if ('assert' in v && v.assert && typeof v.assert === 'object') {
      return dslAssertToComponent(v.assert);
    }
    if ('list' in v && Array.isArray(v.list)) {
      return { mode: 'list', items: v.list.map(dslExprToComponent) };
    }
    if ('gamestate' in v && typeof v.gamestate === 'string') {
      if (!v.args && /^gamestate\.vars\..+$/.test(v.gamestate)) {
        return { mode: 'variable', varId: v.gamestate.slice('gamestate.vars.'.length) };
      }
      return {
        mode: v.at === 'before' ? 'before' : 'state',
        path: v.gamestate,
        args: v.args ? mapValues(v.args, dslArgToComponent) : undefined,
      };
    }
    return v;
  }

export function dslRefToComponent(v) {
    if (!v || typeof v !== 'object') return v;
    if ('param' in v && typeof v.param === 'string') return { mode: 'param', paramId: v.param };
    if ('ref_bool' in v && typeof v.ref_bool === 'string') {
      return { mode: 'boolRef', cid: v.ref_bool };
    }
    if ('condition' in v && v.condition && typeof v.condition === 'object') {
      return { mode: 'boolCond', dsl: v.condition };
    }
    if ('ref' in v && typeof v.ref === 'string') return { mode: 'condition', cid: v.ref };
    if ('assert' in v && v.assert && typeof v.assert === 'object') {
      return dslAssertToComponent(v.assert);
    }
    if ('list' in v && Array.isArray(v.list)) {
      return { mode: 'list', items: v.list.map(dslExprToComponent) };
    }
    if ('gamestate' in v && typeof v.gamestate === 'string') {
      if (!v.args && /^gamestate\.vars\..+$/.test(v.gamestate)) {
        return { mode: 'variable', varId: v.gamestate.slice('gamestate.vars.'.length) };
      }
      return {
        mode: v.at === 'before' ? 'before' : 'state',
        path: v.gamestate,
        args: v.args ? mapValues(v.args, dslArgToComponent) : undefined,
      };
    }
    return v;
  }

export function dslExprToComponent(v) {
    return v && typeof v === 'object' ? dslArgToComponent(v) : v;
  }

  // ---------- 结构与类型 ----------

  /** 内联条件 DSL 的深度（粗粒度，用于编辑器 MAX_DEPTH 门禁） */
function conditionDslDepth(c, depth = 0) {
    if (!c || typeof c !== 'object' || depth > MAX_DEPTH) return depth;
    let max = depth;
    if (c.op === 'and' || c.op === 'or') {
      for (const item of c.items || []) max = Math.max(max, conditionDslDepth(item, depth + 1));
    } else if (c.op === 'not') {
      max = Math.max(max, conditionDslDepth(c.item, depth + 1));
    } else if (c.op === 'if') {
      max = Math.max(max, conditionDslDepth(c.then, depth + 1));
      if (c.else) max = Math.max(max, conditionDslDepth(c.else, depth + 1));
    }
    for (const ref of Object.values(c.refs || {})) {
      if (ref && typeof ref === 'object' && ref.condition) {
        max = Math.max(max, conditionDslDepth(ref.condition, depth + 1));
      } else {
        max = Math.max(max, depth + 1);
      }
    }
    return max;
  }

export function depth(v) {
    if (!isComponent(v)) return 0;
    const mode = modeOf(v);
    if (mode === 'boolRef') return 1;
    if (mode === 'boolCond') return 1 + conditionDslDepth(v.dsl);
    if (mode === 'list') return 1 + Math.max(0, ...(v.items || []).map(depth));
    if (mode === 'assert') {
      return 1 + Math.max(0, ...Object.values(v.args || {}).map(depth));
    }
    if (mode === 'state' || mode === 'before') {
      return 1 + Math.max(0, ...Object.values(v.args || {}).map(depth));
    }
    return 1;
  }

export function isList(v) {
    if (!isComponent(v)) return false;
    const mode = modeOf(v);
    if (mode === 'boolRef' || mode === 'boolCond') return false;
    if (mode === 'condition' || mode === 'list' || mode === 'assert') return true;
    if (mode === 'state' || mode === 'before') {
      return Object.values(v.args || {}).some((a) => {
        const m = isComponent(a) ? modeOf(a) : null;
        return m === 'any' || m === 'condition' || m === 'list' || isList(a);
      });
    }
    return false;
  }

export function summary(v, data) {
    if (!isComponent(v)) return '';
    const mode = modeOf(v);
    if (mode === 'param') {
      const name = data && data.paramNameOf ? data.paramNameOf(v.paramId) : v.paramId;
      return `参数 ${name || '?'}`;
    }
    if (mode === 'condition') return `引用 ${v.cid || '?'}`;
    if (mode === 'boolRef') return `布尔引用 ${v.cid || '?'}`;
    if (mode === 'boolCond') return '内联条件';
    if (mode === 'list') return `列表(${(v.items || []).length})`;
    if (mode === 'variable') return `变量 ${v.varId || '?'}`;
    if (mode === 'any') return '任意';
    const def = (data.statePathDefs() || []).find((d) => d.template === v.path);
    const label = data.pathLabel ? data.pathLabel(v.path) : def ? def.label : '';
    if (mode === 'assert') return `条件列表${label ? ' · ' + label : ''}`;
    return `${mode === 'before' ? '前态' : '当前'}${label ? ' · ' + label : ''}`;
  }

  /** 条件列表值的路径定义（必须是带动态参数的模板） */
export function assertPathDef(v, data) {
    if (!isComponent(v) || modeOf(v) !== 'assert') return null;
    return (data.statePathDefs() || []).find((d) => d.template === v.path) || null;
  }

  /** 参数槽里是否是会产出列表的值组件 */
export function isListArgComponent(a) {
    if (!isComponent(a)) return false;
    const m = modeOf(a);
    return m === 'any' || m === 'condition' || m === 'list' || m === 'assert' || isList(a);
  }

  /** 条件列表值的筛选参数；零个或多个列表参数时返回 null */
export function assertFilterKey(v, data) {
    const def = assertPathDef(v, data);
    if (!def || !(def.params || []).length) return null;
    let key = null;
    for (const p of def.params) {
      if (!isListArgComponent((v.args || {})[p])) continue;
      if (key) return null;
      key = p;
    }
    return key;
  }

  /** 条件列表值产出的列表元素类型 */
export function assertListType(v, data) {
    const key = assertFilterKey(v, data);
    if (!key || !data.filterType) return null;
    return data.filterType(key) || null;
  }

  /** 断言预期值的默认字面量 */
export function defaultStateValue(kind, data) {
    if (kind === 'bool' || kind === 'textVisible') return true;
    if (kind === 'text') return '';
    if (kind === 'phase') return 'ACTION';
    if (kind === 'terrain') return 0;
    if (kind === 'difficulty') return 1;
    const raw = data && data.defaultArg ? data.defaultArg(kind) : 0;
    const n = Number(raw);
    return Number.isInteger(n) ? n : 0;
  }

export function targetKind(kind, data) {
    return data.isListKind && data.isListKind(kind) ? data.filterType(kind) || kind : kind;
  }

export function availableTypes(kind, opts, data) {
    if (opts.depth >= MAX_DEPTH) return [];
    const target = targetKind(kind, data);
    const out = [];
    const defs = data.statePathDefs() || [];
    if (defs.some((d) => data.stateKindOk(d.kind, target))) {
      out.push('state', 'before');
    }
    if (data.stateKindOk('int', target)) out.push('variable');
    if (data.stateKindOk && data.stateKindOk('bool', target)) out.push('boolRef', 'boolCond');
    if (data.filterType(kind) && opts.allowList !== false) out.push('condition', 'list', 'assert');
    if (opts.allowAny) out.push('any');
    if (opts.allowed) return out.filter((t) => opts.allowed.includes(t));
    return out;
  }

export function createDefault(type, kind, opts, data) {
    const target = targetKind(kind, data);
    if (type === 'state' || type === 'before') {
      const def = (data.statePathDefs() || []).find((d) => data.stateKindOk(d.kind, target));
      if (!def) return null;
      const args = {};
      for (const p of def.params || []) args[p] = data.defaultArg(p);
      return { mode: type, path: def.template, args };
    }
    if (type === 'variable') {
      const vars = data.vars() || [];
      return vars.length ? { mode: 'variable', varId: vars[0] } : null;
    }
    if (type === 'boolRef') {
      const candidates = data.boolConditionCandidates ? data.boolConditionCandidates() : [];
      return candidates.length ? { mode: 'boolRef', cid: candidates[0].cid } : null;
    }
    if (type === 'boolCond') {
      return {
        mode: 'boolCond',
        dsl: { op: 'state_assert', path: 'gamestate.finished', cmp: '=', value: true },
      };
    }
    if (type === 'condition') {
      const filterType = data.filterType(kind);
      const candidates = filterType ? data.conditionCandidates(filterType) : [];
      return candidates.length ? { mode: 'condition', cid: candidates[0].cid } : null;
    }
    if (type === 'list') {
      const element = data.filterType(kind);
      if (!element) return null;
      return { mode: 'list', items: [data.defaultArg(element)] };
    }
    if (type === 'assert') {
      const element = data.filterType(kind);
      if (!element) return null;
      const defs = (data.statePathDefs() || []).filter(
        (d) =>
          (d.params || []).length > 0 &&
          (opts.freeKindFilter === false || d.params.some((p) => data.filterType(p) === element)),
      );
      const def = defs[0];
      if (!def) return null;
      const args = {};
      let picked = false;
      for (const p of def.params) {
        if (!picked && data.filterType(p) === element) {
          args[p] = { mode: 'any' };
          picked = true;
        } else {
          args[p] = data.defaultArg(p);
        }
      }
      if (!picked) args[def.params[0]] = { mode: 'any' };
      return {
        mode: 'assert',
        path: def.template,
        cmp: '=',
        value: defaultStateValue(def.kind, data),
        args,
      };
    }
    if (type === 'any') return { mode: 'any' };
    return null;
  }

  /** 列表元素（可嵌套列表/条件/当前值）是否都能放入目标元素类型 */
export function listItemsFit(items, element, depth, data) {
    return (items || []).every((item) => {
      if (!isComponent(item)) return true;
      const type = modeOf(item);
      if (type === 'list') return listItemsFit(item.items, element, depth + 1, data);
      if (type === 'condition') {
        return !data.conditionTypeOf || data.conditionTypeOf(item.cid) === element;
      }
      if (type === 'assert') return assertListType(item, data) === element;
      if (isList(item)) {
        const def = (data.statePathDefs() || []).find((d) => d.template === item.path);
        return !!def && data.stateKindOk(def.kind, element);
      }
      return canUse(item, element, { depth, allowAny: false, allowList: true, allowed: null }, data);
    });
  }

  /** 游离值组件能否放入目标参数槽 */
export function canUse(comp, kind, opts, data) {
    if (!isComponent(comp)) return false;
    if ((opts.depth || 0) >= MAX_DEPTH) return false;
    const type = modeOf(comp);
    // 组合参数：类型兼容即可放入，不进入普通值组件的创建菜单
    if (type === 'param') {
      return !!(data && data.paramTypeOk && data.paramTypeOk(comp.paramId, kind));
    }
    if (type === 'boolRef') {
      if (kind !== 'bool' || typeof comp.cid !== 'string' || !comp.cid) return false;
      const candidates = data && data.boolConditionCandidates ? data.boolConditionCandidates() : null;
      return !candidates || candidates.some((n) => n.cid === comp.cid);
    }
    if (type === 'boolCond') {
      return kind === 'bool' && !!comp.dsl && typeof comp.dsl.op === 'string';
    }
    if (!availableTypes(kind, opts, data).includes(type)) return false;
    const target = targetKind(kind, data);
    const listParam = !!(data.isListKind && data.isListKind(kind));
    const anyState = kind === 'stateAny';
    if (type === 'condition') {
      // 条件/列表在标量参数里也可作为筛选列表，由运行时展开
      const element = data.filterType(kind);
      return !!element && (!data.conditionTypeOf || data.conditionTypeOf(comp.cid) === element);
    }
    if (type === 'list') {
      const element = data.filterType(kind);
      return !!element && listItemsFit(comp.items, element, opts.depth || 0, data);
    }
    if (type === 'assert') {
      const element = data.filterType(kind);
      return !!element && assertListType(comp, data) === element;
    }
    if (type === 'any') return !!opts.allowAny;
    if (type === 'variable') {
      if (listParam) return false;
      return data.stateKindOk('int', target);
    }
    if (type === 'state' || type === 'before') {
      const def = (data.statePathDefs() || []).find((d) => d.template === comp.path);
      if (!def) return false;
      if (isList(comp)) {
        if (anyState) return true;
        const element = data.filterType(kind);
        return !!element && data.stateKindOk(def.kind, element);
      }
      if (listParam) return false;
      return data.stateKindOk(def.kind, target);
    }
    return false;
  }

