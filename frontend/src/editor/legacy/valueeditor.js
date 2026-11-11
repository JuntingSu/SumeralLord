// 触发器值组件编辑器：参数槽、值芯片、配置弹窗、拖拽与递归参数。
// 纯模型函数可在 Node 中测试；DOM 部分由地图编辑器的 scripteditor.js 调用。
import * as Model from './trigger-value-model.js';
const { MAX_DEPTH, isComponent, modeOf, isLiteral, mapValues, assertToDsl, argToDsl, exprToDsl, refToDsl, dslAssertToComponent, dslArgToComponent, dslRefToComponent, dslExprToComponent, depth, isList, summary, assertPathDef, isListArgComponent, assertFilterKey, assertListType, defaultStateValue, targetKind, availableTypes, createDefault, listItemsFit, canUse } = Model;

let ValueEditorRoot = typeof document !== 'undefined' ? document.body : null;
export function setValueEditorRoot(el) { ValueEditorRoot = el || (typeof document !== 'undefined' ? document.body : null); }
const ValueEditor = (() => {
  // ---------- DOM：槽位 ----------

  const TYPE_LABEL = {
    state: '当前值',
    before: '前态值',
    variable: '变量',
    condition: '引用值',
    boolRef: '布尔引用',
    boolCond: '内联条件',
    list: '列表值',
    any: '任意',
    assert: '条件列表值',
    param: '参数',
  };

  const PATH_CATEGORY_LABELS = {
    global: '全局',
    force: '势力',
    tile: '地块',
    soldier: '地块上的兵',
    fog: '迷雾',
    trigger: '触发器',
    text: '文本',
    var: '数字变量',
  };
  const PATH_CATEGORY_ORDER = ['global', 'force', 'tile', 'soldier', 'fog', 'trigger', 'text', 'var'];
  const PATH_ARG_LABELS = { seat: '座次', tile: '地块', trigger: '触发器', text: '文本', var: '数字变量' };
  const PATH_SHORT_LABELS = {
    'gamestate.forces.{seat}.points': '加点',
    'gamestate.tiles.{tile}.fog': '迷雾模式',
    'gamestate.tiles.{tile}.soldier.owner': '归属',
    'gamestate.tiles.{tile}.soldier.strength': '兵力',
    'gamestate.tiles.{tile}.soldier.counter': '反击次数',
    'gamestate.tiles.{tile}.soldier.isLinked': '连通性',
    'gamestate.tiles.{tile}.soldier.hasMovement': '移动力',
    'gamestate.tiles.{tile}.soldier.exists': '是否有兵',
  };

  /** 路径所属层级；地块守军归属同时出现在“地块”和“地块上的兵”下 */
  function pathCategoriesOf(def) {
    if (def.group === 'force') return ['force'];
    if (def.group === 'tile') {
      if (/\.soldier\./.test(def.template)) {
        return def.template.endsWith('.soldier.owner') ? ['tile', 'soldier'] : ['soldier'];
      }
      return ['tile'];
    }
    if (def.group === 'fog') return ['fog'];
    if (def.group === 'trigger') return ['trigger'];
    if (def.group === 'text') return ['text'];
    if (def.group === 'var') return ['var'];
    return ['global'];
  }

  function pathShortLabel(def, category) {
    if (PATH_SHORT_LABELS[def.template]) return PATH_SHORT_LABELS[def.template];
    if (category === 'soldier') return def.label.replace(/^地块守军/, '');
    if (category === 'tile') return def.label.replace(/^地块/, '');
    if (category === 'force') return def.label.replace(/^势力\s*/, '');
    return def.label;
  }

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
      const mode = modeOf(value);
      chip.dataset.mode = mode;
      chip.textContent = summary(value, data);
      chip.title =
        mode === 'param'
          ? '参数占位，名称/类型/映射在组合编辑器第三区维护'
          : `${TYPE_LABEL[mode] || '值组件'}，点击配置`;
      if (mode !== 'param') {
        chip.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          openConfig(opts);
        });
      }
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
                openConfig({ ...opts, value: comp, onConfirm: undefined });
              },
            })),
          );
        });
        target.appendChild(add);
      }
    }

    // 槽里已经有值组件时也允许接收拖入（直接替换，不再强制先删掉）
    wrap.addEventListener('dragover', (e) => {
      const types = [...(e.dataTransfer?.types || [])];
      if (types.includes('text/plain') || types.includes('application/x-trigger-free-value')) {
        e.preventDefault();
        wrap.classList.add('drag-over');
      }
    });
    wrap.addEventListener('dragleave', () => wrap.classList.remove('drag-over'));
    wrap.addEventListener('drop', (e) => {
      e.preventDefault();
      wrap.classList.remove('drag-over');
      const raw = e.dataTransfer?.getData('text/plain') || '';
      if (raw.startsWith('ve:') && data.peekValueDrop) {
        const comp = data.peekValueDrop(raw);
        if (!comp || !canUse(comp, kind, opts, data)) {
          if (data.toast) data.toast('该参数不能使用这个值组件', 'error');
          return;
        }
        // 被顶下来的值组件不丢弃，转回游离值区（自动补的「任意」不算）
        if (isComponent(value) && modeOf(value) !== 'any' && data.parkValue) {
          data.parkValue(value);
        }
        data.takeValueDrop(raw);
        opts.onChange(comp);
        return;
      }
      if (isComponent(value)) return;
      const type = raw;
      if (!availableTypes(kind, opts, data).includes(type)) {
        if (data.toast) data.toast(`该参数不能使用「${TYPE_LABEL[type] || type}」`, 'error');
        return;
      }
      const comp = createDefault(type, kind, opts, data);
      if (!comp) return;
      opts.onChange(comp);
      openConfig({ ...opts, value: comp, onConfirm: undefined });
    });
    return wrap;
  }

  // ---------- DOM：配置弹窗 ----------

  function openConfig(opts) {
    const { value, kind, data } = opts;
    if (!isComponent(value)) return;
    // 「任意」/「参数」没有可配置项：不弹窗
    if (modeOf(value) === 'any' || modeOf(value) === 'param') return;
    const overlay = document.createElement('div');
    overlay.className = 'trg-value-overlay';
    const panel = document.createElement('div');
    panel.className = 'trg-value-panel';
    const head = document.createElement('div');
    head.className = 'trg-value-head';
    head.title = '拖动标题栏移动窗口';
    const title = document.createElement('strong');
    title.textContent = TYPE_LABEL[modeOf(value)] || '值组件';
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'trg-value-close';
    close.textContent = '✕';
    close.title = '取消';
    head.appendChild(title);
    head.appendChild(close);
    const body = document.createElement('div');
    body.className = 'trg-value-body';
    const foot = document.createElement('div');
    foot.className = 'trg-value-foot';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'trg-value-cancel';
    cancel.textContent = '取消';
    const ok = document.createElement('button');
    ok.type = 'button';
    ok.className = 'trg-value-ok';
    ok.textContent = '确认';
    foot.appendChild(cancel);
    foot.appendChild(ok);
    panel.appendChild(head);
    panel.appendChild(body);
    panel.appendChild(foot);
    if (data.renderValueSources) {
      const sources = data.renderValueSources(value);
      if (sources) panel.insertBefore(sources, foot);
    }
    overlay.appendChild(panel);
    (ValueEditorRoot || document.body).appendChild(overlay);

    // 关闭：commit=true 时把编辑结果交回调用方（确认），否则丢弃（取消/✕/点遮罩）。
    const closeAll = (commit) => {
      overlay.remove();
      document.removeEventListener('keydown', onKey);
      if (commit) opts.onConfirm?.(value);
      if (data.rerender) data.rerender();
    };
    close.addEventListener('click', () => closeAll(false));
    cancel.addEventListener('click', () => closeAll(false));
    ok.addEventListener('click', () => closeAll(true));
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) closeAll(false);
    });
    const onKey = (e) => {
      if (e.key === 'Escape') closeAll(false);
    };
    // 新版触发器弹窗按决策保持"无 Esc 关闭"；老版默认行为不变。
    if (opts.closeOnEscape !== false) document.addEventListener('keydown', onKey);

    // 标题栏拖动：改为 fixed 定位后跟随指针，并把窗口限制在可视区域内。
    head.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return;
      const rect = panel.getBoundingClientRect();
      const baseLeft = rect.left;
      const baseTop = rect.top;
      const startX = e.clientX;
      const startY = e.clientY;
      panel.style.position = 'fixed';
      panel.style.margin = '0';
      panel.style.left = `${baseLeft}px`;
      panel.style.top = `${baseTop}px`;
      const onMove = (ev) => {
        const maxLeft = Math.max(0, window.innerWidth - panel.offsetWidth);
        const maxTop = Math.max(0, window.innerHeight - panel.offsetHeight);
        panel.style.left = `${Math.min(maxLeft, Math.max(0, baseLeft + ev.clientX - startX))}px`;
        panel.style.top = `${Math.min(maxTop, Math.max(0, baseTop + ev.clientY - startY))}px`;
      };
      const onUp = () => {
        document.removeEventListener('pointermove', onMove);
        document.removeEventListener('pointerup', onUp);
      };
      document.addEventListener('pointermove', onMove);
      document.addEventListener('pointerup', onUp);
      e.preventDefault();
    });

    /** 暂时隐藏弹窗，从编辑器（棋盘/势力列表）拾取值；选完恢复并重绘 */
    const pickFromEditor = (type, label, onValue) => {
      const overlays = [...document.querySelectorAll('.trg-value-overlay')];
      overlays.forEach((el) => { el.style.display = 'none'; });
      const restore = () => {
        overlays.forEach((el) => { el.style.display = ''; });
        if (data.resetHint) data.resetHint();
        renderBody();
      };
      data.armPick?.({ type, label, onValue, onSettled: restore });
    };

    const baseDepth = depth(value);
    const renderBody = () => {
      body.innerHTML = '';
      const mode = modeOf(value);
      if (mode === 'any') return;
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
        // 从右侧「触发器」列表吸取：点某个触发器取其数字变量
        if (data.armPick) {
          const pick = document.createElement('button');
          pick.type = 'button';
          pick.className = 'trg-value-pick';
          pick.textContent = '拾取';
          pick.title = '暂时关闭弹窗，点击右侧触发器列表中的触发器取其数字变量';
          pick.addEventListener('click', (e) => {
            e.preventDefault();
            pickFromEditor('varId', '数字变量', (id) => {
              value.varId = String(id);
            });
          });
          row.appendChild(pick);
        }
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
        const pickType =
          element === 'tile' ? 'tile'
            : element === 'seat' ? 'force'
              : element === 'trigger' ? 'trigger'
                : element === 'text' ? 'textId'
                  : element === 'var' ? 'varId'
                    : null;
        if (pickType) {
          const pickBtn = document.createElement('button');
          pickBtn.type = 'button';
          pickBtn.className = 'trg-value-list-add';
          pickBtn.textContent = '＋ 从地图拾取';
          pickBtn.title = element === 'tile'
            ? '暂时关闭弹窗，点击棋盘地块加入列表'
            : element === 'seat'
              ? '暂时关闭弹窗，点击势力加入列表'
              : '暂时关闭弹窗，点击触发器拾取';
          pickBtn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            const overlays = [...document.querySelectorAll('.trg-value-overlay')];
            const restore = () => {
              overlays.forEach((el) => { el.style.display = ''; });
              if (data.resetHint) data.resetHint();
              renderBody();
            };
            overlays.forEach((el) => { el.style.display = 'none'; });
            data.armPick?.({
              type: pickType,
              label: element === 'tile' ? '地块' : element === 'seat' ? '势力' : '触发器',
              onValue: (picked) => {
                const item = element === 'tile' || element === 'seat' ? Number(picked) : String(picked);
                value.items = value.items || [];
                if (!value.items.some((x) => !isComponent(x) && String(x) === String(item))) {
                  value.items.push(item);
                }
              },
              onSettled: restore,
            });
          });
          list.appendChild(pickBtn);
        }
        body.appendChild(list);
        return;
      }

      if (mode === 'assert') {
        const element = data.filterType(kind);
        const useFreeTypes = opts.freeKindFilter === false;
        const defs = (data.statePathDefs() || []).filter(
          (d) =>
            (d.params || []).length > 0 &&
            (useFreeTypes || d.params.some((p) => data.filterType(p) === element)),
        );
        value.args = value.args || {};
        value.cmp = value.cmp || '=';
        const line = document.createElement('div');
        line.className = 'trg-value-line';
        let def = defs.find((d) => d.template === value.path) || null;
        const setDef = (next) => {
          value.path = next.template;
          const want = useFreeTypes ? null : element;
          const args = {};
          let picked = false;
          for (const p of next.params) {
            if (!picked && (!want || data.filterType(p) === want)) {
              args[p] = { mode: 'any' };
              picked = true;
            } else {
              args[p] = data.defaultArg(p);
            }
          }
          if (!picked) args[next.params[0]] = { mode: 'any' };
          value.args = args;
          value.value = defaultStateValue(next.kind, data);
          value.valueRef = undefined;
        };
        if (!def && defs.length) {
          setDef(defs[0]);
          def = defs[0];
        }
        if (!def) {
          const hint = document.createElement('p');
          hint.className = 'trg-value-hint';
          hint.textContent = '没有可用于条件列表值的状态路径。';
          body.appendChild(hint);
          return;
        }
        // 补齐缺失参数并清掉路径切换遗留的多余参数，保证提交结构完整
        const defParams = def.params || [];
        for (const key of Object.keys(value.args)) {
          if (!defParams.includes(key)) delete value.args[key];
        }
        for (const p of defParams) {
          if (value.args[p] === undefined) value.args[p] = data.defaultArg(p);
        }

        // 对象 → 属性：只列带动态参数（可产出列表）的路径
        const categories = PATH_CATEGORY_ORDER
          .map((key) => ({ key, defs: defs.filter((d) => pathCategoriesOf(d).includes(key)) }))
          .filter((c) => c.defs.length);
        let category = pathCategoriesOf(def).find((key) => categories.some((c) => c.key === key));
        if (!category) category = categories[0] ? categories[0].key : null;
        const cat = categories.find((c) => c.key === category) || null;

        const subjectRow = document.createElement('label');
        subjectRow.className = 'trg-value-row';
        subjectRow.textContent = '对象';
        const subjectSel = document.createElement('select');
        for (const c of categories) {
          const o = document.createElement('option');
          o.value = c.key;
          o.textContent = PATH_CATEGORY_LABELS[c.key] || c.key;
          subjectSel.appendChild(o);
        }
        subjectSel.value = cat ? cat.key : '';
        subjectSel.addEventListener('change', () => {
          const next = categories.find((c) => c.key === subjectSel.value);
          if (!next || !next.defs.length) return;
          setDef(next.defs[0]);
          renderBody();
        });
        subjectRow.appendChild(subjectSel);
        line.appendChild(subjectRow);

        const attrRow = document.createElement('label');
        attrRow.className = 'trg-value-row';
        attrRow.textContent = '属性';
        const attrSel = document.createElement('select');
        const attrDefs = cat ? cat.defs : defs;
        for (const d of attrDefs) {
          const o = document.createElement('option');
          o.value = d.template;
          o.textContent = pathShortLabel(d, cat ? cat.key : 'global');
          attrSel.appendChild(o);
        }
        attrSel.value = value.path || '';
        attrSel.addEventListener('change', () => {
          const next = attrDefs.find((d) => d.template === attrSel.value);
          if (!next) return;
          setDef(next);
          renderBody();
        });
        attrRow.appendChild(attrSel);
        line.appendChild(attrRow);

        // 筛选参数：只允许能产生列表的参数种类
        const eligible = (def.params || []).filter((p) => data.filterType(p));
        let filterKey = assertFilterKey(value, data);
        if (!filterKey) {
          const existing = (def.params || []).find((p) => isListArgComponent(value.args[p]));
          filterKey = existing || eligible[0] || null;
          // 只在参数为空时补「任意」；用户已经放的值组件不覆盖
          if (filterKey && !isComponent(value.args[filterKey])) {
            value.args[filterKey] = { mode: 'any' };
          }
        }
        // 保证只有一个列表参数：其余列表型参数回落为字面量
        for (const p of def.params || []) {
          if (p !== filterKey && isListArgComponent(value.args[p])) {
            value.args[p] = data.defaultArg(p);
          }
        }
        if (eligible.length > 1) {
          const keyRow = document.createElement('label');
          keyRow.className = 'trg-value-row';
          keyRow.textContent = '筛选参数';
          const keySel = document.createElement('select');
          for (const p of eligible) {
            const o = document.createElement('option');
            o.value = p;
            o.textContent = PATH_ARG_LABELS[p] || p;
            keySel.appendChild(o);
          }
          keySel.value = filterKey || '';
          keySel.addEventListener('change', () => {
            if (filterKey && filterKey !== keySel.value) {
              value.args[filterKey] = data.defaultArg(filterKey);
            }
            value.args[keySel.value] = { mode: 'any' };
            renderBody();
          });
          keyRow.appendChild(keySel);
          line.appendChild(keyRow);
        }

        for (const p of def.params || []) {
          const argValue = value.args[p];
          const isFilter = p === filterKey;
          const row = document.createElement('div');
          row.className = 'trg-value-row';
          const label = document.createElement('span');
          label.className = 'trg-value-arg-label';
          label.textContent = `${PATH_ARG_LABELS[p] || p}${isFilter ? '（筛选）' : ''}`;
          row.appendChild(label);
          const literal = data.literalControl(
            p,
            isComponent(argValue)
              ? data.defaultArg(p)
              : argValue === undefined
                ? data.defaultArg(p)
                : argValue,
            (v) => {
              if (!isComponent(value.args[p])) value.args[p] = v;
            },
          );
          row.appendChild(
            renderSlot({
              ...opts,
              value: isComponent(argValue) ? argValue : undefined,
              kind: p,
              // 只有筛选参数能接收列表/任意；其他参数只能是标量
              allowAny: isFilter,
              allowList: isFilter,
              allowed: null,
              literalArgs: !isFilter,
              depth: baseDepth + 1,
              literal,
              onChange: (comp) => {
                value.args[p] = comp || data.defaultArg(p);
                renderBody();
              },
              data,
            }),
          );
          line.appendChild(row);
        }

        const cmpRow = document.createElement('label');
        cmpRow.className = 'trg-value-row';
        cmpRow.textContent = '比较';
        const cmpSel = document.createElement('select');
        const cmpOptions =
          def.kind === 'int'
            ? [['=', '='], ['!=', '≠'], ['>', '>'], ['<', '<'], ['>=', '≥'], ['<=', '≤']]
            : [['=', '='], ['!=', '≠']];
        if (!cmpOptions.some(([v]) => v === value.cmp)) value.cmp = '=';
        for (const [v, label] of cmpOptions) {
          const o = document.createElement('option');
          o.value = v;
          o.textContent = label;
          cmpSel.appendChild(o);
        }
        cmpSel.value = value.cmp;
        cmpSel.addEventListener('change', () => {
          value.cmp = cmpSel.value;
          renderBody();
        });
        cmpRow.appendChild(cmpSel);
        line.appendChild(cmpRow);

        const valueRow = document.createElement('div');
        valueRow.className = 'trg-value-row';
        const valueLabel = document.createElement('span');
        valueLabel.className = 'trg-value-arg-label';
        valueLabel.textContent = '预期值';
        valueRow.appendChild(valueLabel);
        // 旧数据里的 value_ref 若能解析成模板，就转成可编辑的当前值组件
        if (
          !isComponent(value.valueComp) &&
          typeof value.valueRef === 'string' &&
          value.valueRef &&
          data.resolveStatePath
        ) {
          const parsed = data.resolveStatePath(value.valueRef);
          if (parsed && parsed.template) {
            value.valueComp = { mode: 'state', path: parsed.template, args: { ...parsed.args } };
            delete value.valueRef;
          }
        }
        if (typeof value.valueRef === 'string' && value.valueRef) {
          const hint = document.createElement('span');
          hint.className = 'trg-value-hint';
          hint.textContent = `${value.valueRef}（外部路径，暂不支持编辑）`;
          valueRow.appendChild(hint);
        } else {
          // 预期值也可以用值组件填：类型必须与断言属性一致（allowed 限定 state/变量）
          valueRow.appendChild(
            renderSlot({
              ...opts,
              value: isComponent(value.valueComp) ? value.valueComp : undefined,
              kind: def.kind,
              allowAny: false,
              allowList: false,
              allowed: ['state', 'variable'],
              depth: baseDepth + 1,
              literal: data.literalControl(def.kind, value.value, (v) => {
                value.value = v;
              }),
              onChange: (comp) => {
                if (comp) {
                  value.valueComp = comp;
                  delete value.valueRef;
                } else {
                  delete value.valueComp;
                }
                renderBody();
              },
              data,
            }),
          );
        }
        line.appendChild(valueRow);
        body.appendChild(line);

        const hint = document.createElement('p');
        hint.className = 'trg-value-hint';
        const produced = filterKey ? data.filterType(filterKey) : element;
        hint.textContent =
          `产出列表：${produced || '未知'}；` +
          `按「${filterKey ? PATH_ARG_LABELS[filterKey] || filterKey : '无'}」筛选，重复项运行时去重。`;
        body.appendChild(hint);
        return;
      }

      // state / before：对象 → 参数 → 属性 分级选择
      const target = targetKind(kind, data);
      const defs = data.statePathDefs() || [];
      const kindOk = opts.freeKindFilter === false
        ? () => true
        : (def) => data.stateKindOk(def.kind, target);
      let currentDef = defs.find((d) => d.template === value.path) || null;
      if (!currentDef && data.resolveStatePath) {
        const parsed = data.resolveStatePath(value.path);
        if (parsed) {
          value.path = parsed.template;
          value.args = { ...parsed.args, ...(value.args || {}) };
          currentDef = defs.find((d) => d.template === parsed.template) || null;
        }
      }
      const categories = PATH_CATEGORY_ORDER
        .map((key) => {
          const all = defs.filter((d) => pathCategoriesOf(d).includes(key));
          const compatible = all.filter((d) => kindOk(d));
          return { key, all, compatible };
        })
        .filter((cat) => cat.compatible.length || (currentDef && cat.all.includes(currentDef)))
        // 「数字变量」由独立的「变量」值组件承担，当前值/前态值里不再提供
        .filter((cat) => cat.key !== 'var' || (currentDef && cat.all.includes(currentDef)));
      let category = currentDef
        ? pathCategoriesOf(currentDef).find((key) => categories.some((c) => c.key === key))
        : null;
      if (!category) category = (categories.find((c) => c.compatible.length) || categories[0])?.key;
      const cat = categories.find((c) => c.key === category) || null;

      const setDef = (def, resetArgs) => {
        value.path = def.template;
        const prev = value.args || {};
        const args = {};
        for (const p of def.params || []) {
          args[p] = !resetArgs && prev[p] !== undefined ? prev[p] : data.defaultArg(p);
        }
        value.args = args;
      };

      const line = document.createElement('div');
      line.className = 'trg-value-line';
      if (cat) {
        const subjectRow = document.createElement('label');
        subjectRow.className = 'trg-value-row';
        subjectRow.textContent = '对象';
        const subjectSel = document.createElement('select');
        for (const c of categories) {
          const o = document.createElement('option');
          o.value = c.key;
          o.textContent = PATH_CATEGORY_LABELS[c.key] || c.key;
          o.disabled = c.compatible.length === 0;
          subjectSel.appendChild(o);
        }
        subjectSel.value = cat.key;
        subjectSel.addEventListener('change', () => {
          const next = categories.find((c) => c.key === subjectSel.value);
          const nextDef = next?.compatible[0];
          if (!nextDef) return;
          setDef(nextDef, true);
          renderBody();
        });
        subjectRow.appendChild(subjectSel);
        line.appendChild(subjectRow);

        const def = defs.find((d) => d.template === value.path);
        value.args = value.args || {};
        if (def) {
          for (const p of def.params || []) {
            const argKind = p;
            const argValue = value.args[p];
            const canBeEmpty = argKind === 'tile' || argKind === 'seat';
            const argRow = document.createElement('div');
            argRow.className = 'trg-value-row';
            const label = document.createElement('span');
            label.className = 'trg-value-arg-label';
            label.textContent = PATH_ARG_LABELS[p] || p;
            argRow.appendChild(label);
            const literal = data.literalControl(
              argKind,
              isComponent(argValue) ? data.defaultArg(argKind) : argValue === undefined ? data.defaultArg(argKind) : argValue,
              (v) => {
                if (!isComponent(value.args[p])) value.args[p] = v;
              },
              { allowEmpty: canBeEmpty },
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
            if (canBeEmpty) {
              const pick = document.createElement('button');
              pick.type = 'button';
              pick.className = 'trg-value-pick';
              pick.textContent = '拾取';
              pick.title = argKind === 'tile'
                ? '暂时关闭弹窗，点击棋盘地块取值'
                : '暂时关闭弹窗，点击势力列表取值';
              pick.addEventListener('click', (e) => {
                e.preventDefault();
                pickFromEditor(
                  argKind === 'tile' ? 'tile' : 'force',
                  argKind === 'tile' ? '地块' : '势力',
                  (picked) => {
                    value.args[p] = Number(picked);
                  },
                );
              });
              argRow.appendChild(pick);
            }
            line.appendChild(argRow);
          }
        }

        const attrRow = document.createElement('label');
        attrRow.className = 'trg-value-row';
        attrRow.textContent = '属性';
        const attrSel = document.createElement('select');
        const currentInCat = currentDef && cat.all.includes(currentDef) ? currentDef : null;
        const options = currentInCat && !cat.compatible.includes(currentInCat)
          ? [currentInCat, ...cat.compatible]
          : cat.compatible;
        if (!options.length) {
          const o = document.createElement('option');
          o.value = '';
          o.textContent = '无匹配属性';
          attrSel.appendChild(o);
        }
        for (const d of options) {
          const o = document.createElement('option');
          o.value = d.template;
          o.textContent = (currentInCat && d === currentInCat && !cat.compatible.includes(d) ? '（不兼容）' : '')
            + pathShortLabel(d, cat.key);
          attrSel.appendChild(o);
        }
        attrSel.value = value.path || '';
        attrSel.disabled = options.length === 0;
        attrSel.addEventListener('change', () => {
          const next = cat.all.find((d) => d.template === attrSel.value);
          if (!next) return;
          setDef(next, false);
          renderBody();
        });
        attrRow.appendChild(attrSel);
        line.appendChild(attrRow);
      }
      body.appendChild(line);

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
    assertFilterKey,
    assertListType,
    defaultStateValue,
    PATH_CATEGORY_LABELS,
    PATH_CATEGORY_ORDER,
    pathCategoriesOf,
    pathShortLabel,
    renderSlot,
    openConfig,
  };
})();
export default ValueEditor;
