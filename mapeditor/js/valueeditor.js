// 触发器值组件编辑器：参数槽、值芯片、配置弹窗、拖拽与递归参数。
// 纯模型函数可在 Node 中测试；DOM 部分由地图编辑器的 scripteditor.js 调用。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ValueEditor = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const MAX_DEPTH = 5;
  const MODES = new Set(['state', 'before', 'variable', 'condition', 'ref', 'list', 'any']);

  function isComponent(v) {
    return !!v && typeof v === 'object' && typeof v.mode === 'string' && MODES.has(v.mode);
  }

  function modeOf(v) {
    return v && v.mode === 'ref' ? 'condition' : v && v.mode;
  }

  function isLiteral(v) {
    return !isComponent(v);
  }

  function mapValues(obj, fn) {
    const out = {};
    for (const [k, v] of Object.entries(obj || {})) out[k] = fn(v);
    return out;
  }

  // ---------- 模型 → DSL ----------

  function argToDsl(v) {
    if (!isComponent(v)) return v;
    const mode = modeOf(v);
    if (mode === 'any') return { any: true };
    if (mode === 'condition') return { ref: v.cid };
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

  function exprToDsl(v) {
    return isComponent(v) ? argToDsl(v) : v;
  }

  function refToDsl(v) {
    if (!isComponent(v)) throw new Error('值组件非法');
    const mode = modeOf(v);
    if (mode === 'condition') return { ref: v.cid };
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

  function dslArgToComponent(v) {
    if (!v || typeof v !== 'object') return v;
    if ('any' in v && v.any === true) return { mode: 'any' };
    if ('ref' in v && typeof v.ref === 'string') return { mode: 'condition', cid: v.ref };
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

  function dslRefToComponent(v) {
    if (!v || typeof v !== 'object') return v;
    if ('ref' in v && typeof v.ref === 'string') return { mode: 'condition', cid: v.ref };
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

  function dslExprToComponent(v) {
    return v && typeof v === 'object' ? dslArgToComponent(v) : v;
  }

  // ---------- 结构与类型 ----------

  function depth(v) {
    if (!isComponent(v)) return 0;
    const mode = modeOf(v);
    if (mode === 'list') return 1 + Math.max(0, ...(v.items || []).map(depth));
    if (mode === 'state' || mode === 'before') {
      return 1 + Math.max(0, ...Object.values(v.args || {}).map(depth));
    }
    return 1;
  }

  function isList(v) {
    if (!isComponent(v)) return false;
    const mode = modeOf(v);
    if (mode === 'condition' || mode === 'list') return true;
    if (mode === 'state' || mode === 'before') {
      return Object.values(v.args || {}).some((a) => {
        const m = isComponent(a) ? modeOf(a) : null;
        return m === 'any' || m === 'condition' || m === 'list' || isList(a);
      });
    }
    return false;
  }

  function summary(v, data) {
    if (!isComponent(v)) return '';
    const mode = modeOf(v);
    if (mode === 'condition') return `引用 ${v.cid || '?'}`;
    if (mode === 'list') return `列表(${(v.items || []).length})`;
    if (mode === 'variable') return `变量 ${v.varId || '?'}`;
    if (mode === 'any') return '任意';
    const def = (data.statePathDefs() || []).find((d) => d.template === v.path);
    const label = data.pathLabel ? data.pathLabel(v.path) : def ? def.label : '';
    return `${mode === 'before' ? '前态' : '当前'}${label ? ' · ' + label : ''}`;
  }

  function targetKind(kind, data) {
    return data.isListKind && data.isListKind(kind) ? data.filterType(kind) || kind : kind;
  }

  function availableTypes(kind, opts, data) {
    if (opts.depth >= MAX_DEPTH) return [];
    const target = targetKind(kind, data);
    const out = [];
    const defs = data.statePathDefs() || [];
    if (defs.some((d) => data.stateKindOk(d.kind, target))) {
      out.push('state', 'before');
    }
    if (data.stateKindOk('int', target)) out.push('variable');
    if (data.filterType(kind) && opts.allowList !== false) out.push('condition', 'list');
    if (opts.allowAny) out.push('any');
    if (opts.allowed) return out.filter((t) => opts.allowed.includes(t));
    return out;
  }

  function createDefault(type, kind, opts, data) {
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
    if (type === 'any') return { mode: 'any' };
    return null;
  }

  /** 列表元素（可嵌套列表/条件/当前值）是否都能放入目标元素类型 */
  function listItemsFit(items, element, depth, data) {
    return (items || []).every((item) => {
      if (!isComponent(item)) return true;
      const type = modeOf(item);
      if (type === 'list') return listItemsFit(item.items, element, depth + 1, data);
      if (type === 'condition') {
        return !data.conditionTypeOf || data.conditionTypeOf(item.cid) === element;
      }
      if (isList(item)) {
        const def = (data.statePathDefs() || []).find((d) => d.template === item.path);
        return !!def && data.stateKindOk(def.kind, element);
      }
      return canUse(item, element, { depth, allowAny: false, allowList: true, allowed: null }, data);
    });
  }

  /** 游离值组件能否放入目标参数槽 */
  function canUse(comp, kind, opts, data) {
    if (!isComponent(comp)) return false;
    if ((opts.depth || 0) >= MAX_DEPTH) return false;
    const type = modeOf(comp);
    if (!availableTypes(kind, opts, data).includes(type)) return false;
    const target = targetKind(kind, data);
    const listParam = !!(data.isListKind && data.isListKind(kind));
    if (type === 'condition') {
      if (!listParam) return false;
      const element = data.filterType(kind);
      return !!element && (!data.conditionTypeOf || data.conditionTypeOf(comp.cid) === element);
    }
    if (type === 'list') {
      if (!listParam) return false;
      const element = data.filterType(kind);
      return !!element && listItemsFit(comp.items, element, opts.depth || 0, data);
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
        if (!listParam) return false;
        const element = data.filterType(kind);
        return !!element && data.stateKindOk(def.kind, element);
      }
      if (listParam) return false;
      return data.stateKindOk(def.kind, target);
    }
    return false;
  }

  // ---------- DOM：槽位 ----------

  const TYPE_LABEL = {
    state: '当前值',
    before: '前态值',
    variable: '变量',
    condition: '引用值',
    list: '列表值',
    any: '任意',
  };

  function renderSlot(opts) {
    const { value, kind, data } = opts;
    const wrap = document.createElement('span');
    wrap.className = 'trg-value-slot';
    const target = document.createElement('span');
    target.className = 'trg-value-target';
    wrap.appendChild(target);

    if (isComponent(value)) {
      if (opts.literal) opts.literal.style.display = 'none';
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'trg-value-chip';
      chip.dataset.mode = modeOf(value);
      chip.textContent = summary(value, data);
      chip.title = `${TYPE_LABEL[modeOf(value)] || '值组件'}，点击配置`;
      chip.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        openConfig(opts);
      });
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'trg-value-remove';
      remove.textContent = '×';
      remove.title = '移除值组件';
      remove.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        opts.onChange(undefined);
      });
      target.appendChild(chip);
      target.appendChild(remove);
    } else {
      if (opts.literal) target.appendChild(opts.literal);
      if (opts.allowAdd === true) {
        const add = document.createElement('button');
        add.type = 'button';
        add.className = 'trg-value-add';
        add.textContent = '＋值';
        add.title = '添加值组件';
        const types = availableTypes(kind, opts, data);
        add.disabled = types.length === 0;
        add.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          const rect = add.getBoundingClientRect();
          data.showMenu(
            rect.left,
            rect.bottom + 2,
            types.map((type) => ({
              label: TYPE_LABEL[type] || type,
              action: () => {
                const comp = createDefault(type, kind, opts, data);
                if (!comp) return;
                opts.onChange(comp);
                openConfig({ ...opts, value: comp });
              },
            })),
          );
        });
        target.appendChild(add);
      }
    }

    wrap.addEventListener('dragover', (e) => {
      if (!isComponent(value)) {
        e.preventDefault();
        wrap.classList.add('drag-over');
      }
    });
    wrap.addEventListener('dragleave', () => wrap.classList.remove('drag-over'));
    wrap.addEventListener('drop', (e) => {
      e.preventDefault();
      wrap.classList.remove('drag-over');
      if (isComponent(value)) return;
      const raw = e.dataTransfer?.getData('text/plain') || '';
      if (raw.startsWith('ve:') && data.peekValueDrop) {
        const comp = data.peekValueDrop(raw);
        if (!comp || !canUse(comp, kind, opts, data)) {
          if (data.toast) data.toast('该参数不能使用这个值组件', 'error');
          return;
        }
        data.takeValueDrop(raw);
        opts.onChange(comp);
        return;
      }
      const type = raw;
      if (!availableTypes(kind, opts, data).includes(type)) {
        if (data.toast) data.toast(`该参数不能使用「${TYPE_LABEL[type] || type}」`, 'error');
        return;
      }
      const comp = createDefault(type, kind, opts, data);
      if (!comp) return;
      opts.onChange(comp);
      openConfig({ ...opts, value: comp });
    });
    return wrap;
  }

  // ---------- DOM：配置弹窗 ----------

  function openConfig(opts) {
    const { value, kind, data } = opts;
    if (!isComponent(value)) return;
    const overlay = document.createElement('div');
    overlay.className = 'trg-value-overlay';
    const panel = document.createElement('div');
    panel.className = 'trg-value-panel';
    const head = document.createElement('div');
    head.className = 'trg-value-head';
    const title = document.createElement('strong');
    title.textContent = TYPE_LABEL[modeOf(value)] || '值组件';
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'trg-value-close';
    close.textContent = '✕';
    head.appendChild(title);
    head.appendChild(close);
    const body = document.createElement('div');
    body.className = 'trg-value-body';
    panel.appendChild(head);
    panel.appendChild(body);
    if (data.renderValueSources) {
      const sources = data.renderValueSources(value);
      if (sources) panel.appendChild(sources);
    }
    overlay.appendChild(panel);
    document.body.appendChild(overlay);

    const closeAll = () => {
      overlay.remove();
      if (data.rerender) data.rerender();
    };
    close.addEventListener('click', closeAll);
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) closeAll();
    });
    const onKey = (e) => {
      if (e.key === 'Escape') {
        document.removeEventListener('keydown', onKey);
        closeAll();
      }
    };
    document.addEventListener('keydown', onKey);

    const baseDepth = depth(value);
    const renderBody = () => {
      body.innerHTML = '';
      const mode = modeOf(value);
      if (mode === 'any') {
        const p = document.createElement('p');
        p.className = 'trg-value-hint';
        p.textContent = '任意：在筛选/路径参数中表示不限。';
        body.appendChild(p);
        return;
      }
      if (mode === 'variable') {
        const row = document.createElement('label');
        row.className = 'trg-value-row';
        row.textContent = '变量';
        const sel = document.createElement('select');
        for (const id of data.vars() || []) {
          const o = document.createElement('option');
          o.value = id;
          o.textContent = id;
          sel.appendChild(o);
        }
        sel.value = value.varId || '';
        sel.addEventListener('change', () => {
          value.varId = sel.value;
        });
        row.appendChild(sel);
        body.appendChild(row);
        return;
      }
      if (mode === 'condition') {
        const type = opts.freeKindFilter === false ? null : data.filterType(kind);
        const candidates = type
          ? data.conditionCandidates(type)
          : (data.allConditionCandidates ? data.allConditionCandidates() : []);
        const row = document.createElement('label');
        row.className = 'trg-value-row';
        row.textContent = `引用条件（${type || '全部'}）`;
        const sel = document.createElement('select');
        if (!candidates.length) {
          const o = document.createElement('option');
          o.value = '';
          o.textContent = '没有匹配的筛选条件';
          sel.appendChild(o);
        }
        for (const c of candidates) {
          const o = document.createElement('option');
          o.value = c.cid;
          o.textContent = `${c.cid} ${c.label || ''}`;
          sel.appendChild(o);
        }
        sel.value = value.cid || '';
        sel.addEventListener('change', () => {
          value.cid = sel.value;
        });
        row.appendChild(sel);
        body.appendChild(row);
        return;
      }
      if (mode === 'list') {
        let element = data.filterType(kind);
        if (opts.listKindChoices) {
          const row = document.createElement('label');
          row.className = 'trg-value-row';
          row.textContent = '元素类型';
          const sel = document.createElement('select');
          for (const [v, label] of opts.listKindChoices) {
            const o = document.createElement('option');
            o.value = v;
            o.textContent = label;
            sel.appendChild(o);
          }
          sel.value = value.listKind || kind;
          sel.addEventListener('change', () => {
            value.listKind = sel.value;
            opts.kind = sel.value;
            renderBody();
          });
          row.appendChild(sel);
          body.appendChild(row);
          element = data.filterType(value.listKind || kind);
        }
        const hint = document.createElement('p');
        hint.className = 'trg-value-hint';
        hint.textContent = `元素类型：${element || '未知'}；非空，重复项运行时去重。`;
        body.appendChild(hint);
        const list = document.createElement('div');
        list.className = 'trg-value-list';
        (value.items || []).forEach((item, index) => {
          const row = document.createElement('div');
          row.className = 'trg-value-list-row';
          const literal = data.literalControl(
            element,
            isComponent(item) ? data.defaultArg(element) : item,
            (v) => {
              if (!isComponent(value.items[index])) value.items[index] = v;
            },
          );
          row.appendChild(
            renderSlot({
              ...opts,
              value: isComponent(item) ? item : undefined,
              kind: element,
              allowAny: false,
              allowList: true,
              depth: baseDepth,
              literal,
              onChange: (comp) => {
                value.items[index] = comp || data.defaultArg(element);
                renderBody();
              },
              data,
            }),
          );
          const del = document.createElement('button');
          del.type = 'button';
          del.className = 'trg-value-list-del';
          del.textContent = '×';
          del.disabled = (value.items || []).length <= 1;
          del.addEventListener('click', () => {
            value.items.splice(index, 1);
            renderBody();
          });
          row.appendChild(del);
          list.appendChild(row);
        });
        const add = document.createElement('button');
        add.type = 'button';
        add.className = 'trg-value-list-add';
        add.textContent = '＋ 添加元素';
        add.addEventListener('click', () => {
          value.items = value.items || [];
          value.items.push(data.defaultArg(element));
          renderBody();
        });
        list.appendChild(add);
        body.appendChild(list);
        return;
      }

      // state / before
      const target = targetKind(kind, data);
      const defs = data.statePathDefs() || [];
      const row = document.createElement('label');
      row.className = 'trg-value-row';
      row.textContent = '状态路径';
      const sel = document.createElement('select');
      const compatible = opts.freeKindFilter === false
        ? defs
        : defs.filter((d) => data.stateKindOk(d.kind, target));
      const current = defs.find((d) => d.template === value.path);
      const options = current && !compatible.includes(current) ? [current, ...compatible] : compatible;
      for (const d of options) {
        const o = document.createElement('option');
        o.value = d.template;
        o.textContent = (current && d === current && !compatible.includes(d) ? '（不兼容）' : '') + d.label;
        sel.appendChild(o);
      }
      sel.value = value.path || '';
      sel.addEventListener('change', () => {
        const def = defs.find((d) => d.template === sel.value);
        if (!def) return;
        value.path = def.template;
        const args = {};
        for (const p of def.params || []) args[p] = data.defaultArg(p);
        value.args = args;
        renderBody();
      });
      row.appendChild(sel);
      body.appendChild(row);

      const def = defs.find((d) => d.template === value.path);
      value.args = value.args || {};
      if (def) {
        for (const p of def.params || []) {
          const argKind = p;
          const argValue = value.args[p];
          const argRow = document.createElement('div');
          argRow.className = 'trg-value-row';
          const label = document.createElement('span');
          label.className = 'trg-value-arg-label';
          label.textContent = p;
          argRow.appendChild(label);
          const literal = data.literalControl(
            argKind,
            isComponent(argValue) ? data.defaultArg(argKind) : argValue === undefined ? data.defaultArg(argKind) : argValue,
            (v) => {
              if (!isComponent(value.args[p])) value.args[p] = v;
            },
          );
          argRow.appendChild(
            renderSlot({
              ...opts,
              value: isComponent(argValue) ? argValue : undefined,
              kind: argKind,
              allowAny: !opts.literalArgs,
              allowList: !opts.literalArgs,
              allowed: opts.literalArgs ? [] : null,
              depth: baseDepth,
              literal,
              onChange: (comp) => {
                value.args[p] = comp || data.defaultArg(argKind);
                renderBody();
              },
              data,
            }),
          );
          body.appendChild(argRow);
        }
      }

      const typeHint = document.createElement('p');
      typeHint.className = 'trg-value-hint';
      const listNow = isList(value);
      if (listNow && !data.filterType(kind) && !(data.isListKind && data.isListKind(kind))) {
        typeHint.textContent = '警告：该值因路径参数含筛选变量而变成列表，当前参数不能接收列表。';
      } else if (!listNow && data.isListKind && data.isListKind(kind)) {
        typeHint.textContent = '警告：该参数需要列表值。';
      } else {
        typeHint.textContent = `类型：${listNow ? '列表' : '标量'}（${data.filterType(kind) || target}）`;
      }
      body.appendChild(typeHint);
    };

    renderBody();
  }

  return {
    MAX_DEPTH,
    isComponent,
    depth,
    isList,
    summary,
    componentToRef: refToDsl,
    refToComponent: dslRefToComponent,
    componentToArg: argToDsl,
    argToComponent: dslArgToComponent,
    createDefault,
    canUse,
    renderSlot,
    openConfig,
  };
});
