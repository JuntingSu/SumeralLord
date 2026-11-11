// 触发器判定与 DSL 构建：从 scripteditor.js 原样抽出，规则/文案不变。
import ValueEditor from './valueeditor.js';
import StatePaths from './statepaths.js';
import { defOf, defOfOp } from './catalog.js';

export function createTriggerBuild({
  getState,
  getMap,
  convertParam,
  refKindOf,
  refFilterType,
  isListRefKind,
  refStateKindOk,
  pathArgFilterType,
  mapStateCtx,
  defaultPathArg,
  specialPathComponent,
  specialComponentPath,
  findTextDefinition,
  findChoiceTextDefinition,
  encodePlacement,
  collectTextIds,
  collectVarIds,
  paramTypeOk,
  PHASES,
  TERRAINS,
  AI_LEVELS,
}) {
  /** 值组件模型的轻量数据上下文：这里只需要路径定义与筛选类型 */
  function valueEditorData() {
    return {
      statePathDefs: () => StatePaths.DEFS,
      filterType: (kind) => refFilterType(kind),
    };
  }

  function ctxOf(map) {
    const ids = new Set((map.triggers || []).map((t) => t.id));
    if (getState().editing) ids.add(getState().editing.id);
    return {
      total: map.row * map.column,
      seats: new Set(map.player_list.map((p) => p.seat)),
      teams: new Set(map.player_list.map((p) => p.team)),
      seatCount: map.player_list.length,
      ids,
      texts: collectTextIds(),
      vars: collectVarIds(),
    };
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

  function collectEditorConditions() {
    const out = [];
    walk(getState().cond, (n) => {
      if (n && n.kind === 'condition') out.push(n);
      return false;
    });
    return out;
  }

  /** 编辑器模型下条件会产生哪种筛选列表（不产生/混合类型返回 null） */
  function editorConditionFilterType(node, seen = new Set()) {
    if (!node) return null;
    if (node.uid && seen.has(node.uid)) return null;
    if (node.uid) seen.add(node.uid);
    if (node.op === 'not') return null;
    if (node.op === 'if') {
      const thenType = (node.children || []).length === 1
        ? editorConditionFilterType(node.children[0], seen)
        : null;
      const elseType = (node.elseChildren || []).length === 1
        ? editorConditionFilterType(node.elseChildren[0], seen)
        : null;
      return thenType && elseType && thenType === elseType ? thenType : null;
    }
    if (node.op === 'and' || node.op === 'or') {
      const types = [];
      for (const child of node.children || []) {
        const t = editorConditionFilterType(child, seen);
        if (t) types.push(t);
      }
      if (!types.length) return null;
      return types.every((t) => t === types[0]) ? types[0] : null;
    }
    if (node.op === 'state_assert') {
      for (const [key, arg] of Object.entries(node.filterArgs || {})) {
        if (!ValueEditor.isComponent(arg)) continue;
        if (
          arg.mode === 'any' ||
          arg.mode === 'condition' ||
          arg.mode === 'ref' ||
          ValueEditor.isList(arg)
        ) {
          return pathArgFilterType(key);
        }
      }
      return null;
    }
    const def = defOf('condition', node.op);
    for (const [key, ref] of Object.entries(node.refs || {})) {
      if (ref.mode === 'assert') {
        const type = ValueEditor.assertListType(ref, valueEditorData());
        if (type) return type;
        continue;
      }
      if (ref.mode !== 'condition') continue;
      const param = def?.params?.find((p) => p.key === key);
      const kind = refKindOf(node, param);
      return refFilterType(kind);
    }
    return null;
  }

  function conditionCandidates(type) {
    return collectEditorConditions().filter(
      (n) => n.cid && editorConditionFilterType(n) === type,
    );
  }

  /** 所有带 cid 的条件：布尔引用不要求产出列表 */
  function allConditionCandidates() {
    return collectEditorConditions().filter((n) => n.cid);
  }

  function boolConditionCandidates() {
    return allConditionCandidates();
  }

  /** 把编辑器里的值组件校验并转成 DSL refs */
  function buildNodeRefs(node, def, ctx) {
    const out = {};
    let listRefs = 0;
    for (const [key, ref] of Object.entries(node.refs || {})) {
      const param = def.params.find((p) => p.key === key);
      if (!param) throw new Error(`参数「${key}」不支持值组件`);
      // 组合参数可以挂在任何 catalog 参数上（包括 compare/position 这类没有 refKind 的枚举）
      if (ref && typeof ref === 'object' && ref.mode === 'param') {
        const paramKind = refKindOf(node, param) || param.type;
        if (!paramTypeOk || !paramTypeOk(ref.paramId, paramKind)) {
          throw new Error(`参数「${param.label}」与组合参数类型不匹配`);
        }
        out[key] = { param: ref.paramId };
        continue;
      }
      const kind = refKindOf(node, param);
      if (!kind) throw new Error(`参数「${key}」不支持值组件`);
      if (!ValueEditor.isComponent(ref)) throw new Error(`参数「${param.label}」的值组件非法`);
      // 「任意」值组件不是运行时 ref，由 buildLeaf 翻译成参数的字面量 any
      if (ref.mode === 'any') continue;
      // 数字变量的初值/修改值：由 buildLeaf 转成 init_ref / param_ref
      if ((node.op === 'declare' && key === 'init') || (node.op === 'change' && key === 'param')) {
        continue;
      }
      if (ValueEditor.isList(ref)) {
        listRefs += 1;
        if (listRefs > 1) throw new Error('每个组件最多引用一个列表值');
        if (!refFilterType(kind)) throw new Error(`参数「${param.label}」不能接收列表值`);
      } else if (isListRefKind(kind)) {
        throw new Error(`参数「${param.label}」需要列表值`);
      }
      const mode = ref.mode === 'ref' ? 'condition' : ref.mode;
      if (mode === 'boolRef') {
        if (kind !== 'bool') throw new Error(`参数「${param.label}」只能接收布尔值`);
        const target = allConditionCandidates().find((n) => n.cid === ref.cid);
        if (!target) {
          throw new Error(`「${param.label}」引用的条件「${ref.cid}」不存在`);
        }
      } else if (mode === 'boolCond') {
        if (kind !== 'bool') throw new Error(`参数「${param.label}」只能接收布尔值`);
        if (!ref.dsl || typeof ref.dsl !== 'object' || typeof ref.dsl.op !== 'string') {
          throw new Error(`「${param.label}」的内联条件不完整`);
        }
      } else if (mode === 'condition') {
        const type = refFilterType(kind);
        if (!type) throw new Error(`参数「${param.label}」不能接收筛选列表`);
        const target = conditionCandidates(type).find((n) => n.cid === ref.cid);
        if (!target) {
          throw new Error(`「${param.label}」引用的条件「${ref.cid}」不存在或筛选类型不匹配`);
        }
      } else if (mode === 'state' || mode === 'before' || mode === 'variable') {
        const stateKind =
          mode === 'variable'
            ? 'int'
            : (StatePaths.DEFS.find((d) => d.template === ref.path)?.kind ??
              StatePaths.parse(String(ref.path || ''))?.def.kind);
        const targetKind = isListRefKind(kind) ? refFilterType(kind) : kind;
        if (!stateKind || !refStateKindOk(stateKind, targetKind)) {
          throw new Error(`「${param.label}」与 gamestate 变量类型不匹配`);
        }
      } else if (mode === 'assert') {
        const type = refFilterType(kind);
        if (!type || ValueEditor.assertListType(ref, valueEditorData()) !== type) {
          throw new Error(`参数「${param.label}」的条件列表值筛选类型不匹配`);
        }
      }
      out[key] = ValueEditor.componentToRef(ref);
    }
    return out;
  }

  /** 给组件构建错误补上「[cN]」来源，并把 cid 挂在错误对象上供 UI 定位 */
  function withNodeCid(node, error) {
    const err = error instanceof Error ? error : new Error(String(error));
    if (!node || !node.cid || err.cid) return err;
    const message = err.message.startsWith('[') ? err.message : `[${node.cid}] ${err.message}`;
    const wrapped = new Error(message);
    wrapped.cid = String(node.cid);
    return wrapped;
  }

  function buildLeaf(node, ctx) {
    try {
      return buildLeafInner(node, ctx);
    } catch (error) {
      throw withNodeCid(node, error);
    }
  }

  function buildLeafInner(node, ctx) {
    const def = defOf(node.kind, node.op);
    if (!def || def.group || def.branches) throw new Error('组件不存在');
    const meta = {};
    if (node.cid) meta.cid = String(node.cid);
    const refs = node.op === 'state_assert' ? {} : buildNodeRefs(node, def, ctx);
    if (Object.keys(refs).length) meta.refs = refs;
    const hasRef = (key) => Object.prototype.hasOwnProperty.call(refs, key);
    if (node.op === 'state_assert') {
      const path = String(node.params.path || '').trim();
      const templateDef =
        StatePaths.DEFS.find((d) => d.template === path && d.params.length > 0) || null;
      const parsed = templateDef ? null : StatePaths.parse(path);
      if (!templateDef && !parsed) throw new Error('请选择「变量」');
      const kind = templateDef ? templateDef.kind : parsed.def.kind;
      const nullable = templateDef ? !!templateDef.nullable : !!parsed.def.nullable;
      let args;
      if (templateDef) {
        args = {};
        let filterCount = 0;
        for (const p of templateDef.params) {
          const flow = node.filterArgs?.[p] ?? defaultPathArg(p, mapStateCtx());
          if (ValueEditor.isComponent(flow)) {
            const mode = flow.mode === 'ref' ? 'condition' : flow.mode;
            if (mode === 'any' || mode === 'condition' || ValueEditor.isList(flow)) {
              filterCount += 1;
            }
            args[p] = ValueEditor.componentToArg(flow);
            continue;
          }
          const v = String(flow ?? '').trim();
          if (!v) throw new Error(`请填写「${p}」参数`);
          if (p === 'seat') {
            if (v === 'player') args.seat = 'player';
            else {
              const n = Number(v);
              if (!Number.isInteger(n) || !ctx.seats.has(n)) throw new Error('筛选座次非法');
              args.seat = n;
            }
          } else if (p === 'tile') {
            const n = Number(v);
            if (!Number.isInteger(n) || n < 0 || n >= ctx.total) throw new Error('筛选地块非法');
            args.tile = n;
          } else if (p === 'trigger') {
            if (!ctx.ids.has(v)) throw new Error('筛选触发器非法');
            args.trigger = v;
          } else if (p === 'text') {
            if (!(ctx.texts ?? new Set()).has(v)) throw new Error('筛选文本非法');
            args.text = v;
          } else if (p === 'var') {
            if (!(ctx.vars ?? new Set()).has(v)) throw new Error('筛选数字变量非法');
            args.var = v;
          } else {
            args[p] = v;
          }
        }
        if (filterCount > 1) throw new Error('每个断言最多设置一个筛选参数');
      }
      const base = { op: 'state_assert', ...meta, path, ...(args ? { args } : {}) };
      // 比较符也可以是组合参数：类型必须是 compare；发布时不知道具体比较符，按 '=' 做结构校验
      const cmpRef = node.refs?.cmp;
      const cmpIsParam = !!cmpRef && cmpRef.mode === 'param';
      if (cmpIsParam && paramTypeOk && !paramTypeOk(cmpRef.paramId, 'compare')) {
        throw new Error('比较参数类型不匹配');
      }
      const cmp = cmpIsParam ? '=' : String(node.params.cmp || '=').trim() || '=';
      if (!cmpIsParam && !['=', '!=', '>', '<', '>=', '<=', 'changed'].includes(cmp)) {
        throw new Error('「比较」非法');
      }
      // “改变”比较本步骤前后值，不需要预期值
      if (cmp === 'changed') return { ...base, cmp };
      const special = node.specialValues?.value;
      if (special && special.mode === 'param') {
        if (paramTypeOk && !paramTypeOk(special.paramId, kind)) {
          throw new Error('预期值参数类型不匹配');
        }
        return { ...base, cmp, value_param: special.paramId };
      }
      // 比较符是参数时，使用者可能选“改变”，此时不需要预期值
      if (
        cmpIsParam &&
        !special &&
        !String(node.params.value ?? '').trim() &&
        !String(node.params.value_ref ?? '').trim()
      ) {
        return { ...base, cmp };
      }
      const mode = special ? 'gamestate' : String(node.params.value_mode || 'literal');
      if (mode === 'gamestate') {
        const ref = special
          ? specialComponentPath(special)
          : String(node.params.value_ref ?? '').trim();
        if (!ref) throw new Error('请选择「预期值变量」');
        if (
          !StatePaths.validatePath(ref, {
            total: ctx.total,
            seats: ctx.seats,
            ids: ctx.ids,
            texts: ctx.texts ?? new Set(),
            vars: ctx.vars ?? new Set(),
          })
        ) {
          throw new Error('「预期值变量」非法');
        }
        const parsedRef = StatePaths.parse(ref);
        if (!parsedRef || !refStateKindOk(parsedRef.def.kind, kind)) {
          throw new Error('「预期值变量」与断言类型不匹配');
        }
        if (cmp !== '=' && cmp !== '!=') {
          if (kind !== 'int' || parsedRef.def.kind !== 'int') {
            throw new Error('只有整数变量支持大小比较');
          }
        }
        return { ...base, cmp, value_ref: ref };
      }
      const raw = String(node.params.value ?? '').trim();
      if (raw === '') throw new Error('请填写「预期值」');
      if (raw === 'player' && (kind === 'seat' || kind === 'owner')) {
        if (cmp !== '=' && cmp !== '!=') throw new Error('只有整数变量支持大小比较');
        return { ...base, cmp, value: 'player' };
      }
      if (raw === 'null') {
        if (!(nullable || kind === 'owner')) throw new Error('「预期值」不能为无');
        if (cmp !== '=' && cmp !== '!=') throw new Error('只有整数变量支持大小比较');
        return { ...base, cmp, value: null };
      }
      if (cmp !== '=' && cmp !== '!=' && kind !== 'int') throw new Error('只有整数变量支持大小比较');
      let value;
      switch (kind) {
        case 'int': {
          const n = Number(raw);
          if (!Number.isInteger(n)) throw new Error('「预期值」需为整数');
          value = n;
          break;
        }
        case 'bool':
          value = raw === 'true';
          break;
        case 'text':
          value = raw;
          break;
        case 'phase':
          if (!PHASES.includes(raw)) throw new Error('「预期值」阶段非法');
          value = raw;
          break;
        case 'terrain': {
          const n = Number(raw);
          if (!TERRAINS.includes(n)) throw new Error('「预期值」地形非法');
          value = n;
          break;
        }
        case 'difficulty': {
          const n = Number(raw);
          if (!AI_LEVELS.includes(n)) throw new Error('「预期值」AI 难度非法');
          value = n;
          break;
        }
        case 'seat': {
          const n = Number(raw);
          if (!Number.isInteger(n) || !ctx.seats.has(n)) throw new Error('「预期值」需为现有势力座次');
          value = n;
          break;
        }
        case 'owner': {
          const n = Number(raw);
          if (!(n === 0 || n === 255 || ctx.seats.has(n))) throw new Error('「预期值」归属非法');
          value = n;
          break;
        }
        case 'intent': {
          if (!StatePaths.INTENTS.includes(raw)) throw new Error('「预期值」意图类型非法');
          value = raw;
          break;
        }
        case 'textVisible':
          value = raw === 'true';
          break;
        default:
          value = raw;
      }
      return { ...base, cmp, value };
    }
    if (node.op === 'declare' || node.op === 'change') {
      const varId = String(node.params.var_id || '').trim();
      if (!hasRef('var_id')) {
        if (!varId) throw new Error('请填写「ID」');
        if (varId.length > 64) throw new Error('变量 id 不能超过 64 个字符');
      }
      const pathCtx = {
        total: ctx.total,
        seats: ctx.seats,
        ids: ctx.ids,
        texts: ctx.texts ?? new Set(),
        vars: ctx.vars ?? new Set(),
      };
      const varOut = hasRef('var_id') ? {} : { var_id: varId };
      const valueKey = node.op === 'declare' ? 'init' : 'param';
      const changeOperator = () => {
        const operator = String(node.params.operator || '+');
        if (!['+', '-', '*', '/', '='].includes(operator)) throw new Error('「运算符」非法');
        if (!hasRef('var_id') && !pathCtx.vars.has(varId)) {
          throw new Error(`数字变量「${varId}」尚未设置`);
        }
        return operator;
      };
      // 值槽里挂了值组件（当前值/变量）→ 写成 init_ref / param_ref
      const valueComp = node.refs?.[valueKey];
      if (valueComp) {
        if (valueComp.mode === 'param') {
          if (paramTypeOk && !paramTypeOk(valueComp.paramId, 'int')) {
            throw new Error('「值」参数类型不匹配');
          }
          if (node.op === 'declare') {
            return { op: 'declare', ...meta, ...varOut, init_param: valueComp.paramId };
          }
          return {
            op: 'change',
            ...meta,
            ...varOut,
            operator: changeOperator(),
            param_param: valueComp.paramId,
          };
        }
        const ref = specialComponentPath(valueComp);
        if (!ref) throw new Error('「值」的 gamestate 参数需填具体值');
        if (!StatePaths.validatePath(ref, pathCtx)) throw new Error('「值」的 gamestate 变量非法');
        const parsedRef = StatePaths.parse(ref);
        if (!parsedRef || parsedRef.def.kind !== 'int') throw new Error('「值」需为整数');
        if (node.op === 'declare') return { op: 'declare', ...meta, ...varOut, init_ref: ref };
        return { op: 'change', ...meta, ...varOut, operator: changeOperator(), param_ref: ref };
      }
      const raw = String(node.params[valueKey] ?? '').trim();
      if (raw === '') throw new Error('请填写「值」');
      const n = Number(raw);
      if (!Number.isInteger(n)) throw new Error('「值」需为整数');
      if (node.op === 'declare') return { op: 'declare', ...meta, ...varOut, init: n };
      return { op: 'change', ...meta, ...varOut, operator: changeOperator(), param: n };
    }
    if (node.op === 'show_text' || node.op === 'show_choice_text') {
      const textId = String(node.params.text_id || '').trim();
      if (!hasRef('text_id') && !textId) throw new Error('请填写「文本ID」');
      const pPlacement = def.params.find((p) => p.key === 'placement');
      const hasNodeRefs = Object.keys(refs).length > 0;
      // 引用已有选项文本：两种显示文本都统一按“再次显示选项文本”处理
      const choiceRef = hasNodeRefs ? null : findChoiceTextDefinition(textId, node);
      if (choiceRef) {
        if (
          !choiceRef.options.length ||
          choiceRef.options.some((o) => !String(o).trim())
        ) {
          throw new Error('被引用的选项文本还没有有效选项');
        }
        const placementRaw =
          choiceRef.placement || String(node.params.placement || '') || 'screen:top-right';
        return {
          op: 'show_choice_text',
          ...meta,
          text_id: textId,
          text: choiceRef.text,
          placement: convertParam(pPlacement, placementRaw, ctx),
          options: choiceRef.options,
        };
      }
      // 普通显示文本引用已有普通文本
      if (node.op === 'show_text' && !hasNodeRefs) {
        const textRef = findTextDefinition(textId, node);
        if (textRef) {
          const placementRaw =
            textRef.placement || String(node.params.placement || '') || 'screen:top-right';
          return {
            op: 'show_text',
            ...meta,
            text_id: textId,
            text: textRef.text,
            placement: convertParam(pPlacement, placementRaw, ctx),
          };
        }
      }
    }
    const out = { op: node.op, ...meta };
    const patch = {};
    let patchCount = 0;
    for (const p of def.params) {
      const raw = String(node.params[p.key] ?? '').trim();
      // 「任意」值组件：写成参数的字面量 any（运行时只认这个）
      if (node.refs?.[p.key]?.mode === 'any') {
        if (!p.any) throw new Error(`参数「${p.label}」不能为“任意”`);
        if (p.patch) {
          patch[p.key] = 'any';
          patchCount++;
        } else {
          out[p.key] = 'any';
        }
        continue;
      }
      // 该参数由引用提供：不写具体值；patch 项保留 unchanged 占位
      if (hasRef(p.key)) {
        if (p.patch) patch[p.key] = 'unchanged';
        continue;
      }
      // 列表参数允许空（空数组 = 不包含任何项）
      if (p.type === 'tileList') {
        out[p.key] = convertParam(p, raw, ctx);
        continue;
      }
      if (raw === '') throw new Error(`请填写「${p.label}」`);
      const val = convertParam(p, raw, ctx);
      if (p.patch) {
        patch[p.key] = val;
        if (raw !== 'unchanged') patchCount++;
      } else {
        out[p.key] = val;
      }
    }
    if (def.params.some((p) => p.patch)) {
      const refPatch = def.params.some((p) => p.patch && hasRef(p.key));
      if (patchCount === 0 && !refPatch) throw new Error('「修改」类效果至少填写一个修改项');
      out.patch = patch;
    }
    if (node.op === 'show_choice_text') {
      const options = (node.choiceOptions || []).map((o) => String(o).trim());
      if (!options.length) throw new Error('请至少添加一个选项');
      if (options.some((o) => o === '')) throw new Error('选项内容不能为空');
      if (options.some((o) => o.length > 4000)) throw new Error('单个选项不能超过 4000 个字符');
      out.options = options;
    }
    return out;
  }

  function buildCondition(node, ctx) {
    try {
      return buildConditionInner(node, ctx);
    } catch (error) {
      throw withNodeCid(node, error);
    }
  }

  function buildConditionInner(node, ctx) {
    if (node.kind !== 'condition') throw new Error('条件区只能放条件组件');
    const def = defOf('condition', node.op);
    if (!def) throw new Error('未知条件组件');
    const meta = node.cid ? { cid: String(node.cid) } : {};
    if (def.branches) {
      const refs = buildNodeRefs(node, def, ctx);
      const out = { op: 'if', ...meta, test: node.params.test !== 'false' };
      if (Object.keys(refs).length) out.refs = refs;
      out.then = buildConditionBranch(node.children || [], ctx, '则');
      const elseCond = buildConditionBranch(node.elseChildren || [], ctx, null);
      if (elseCond) out.else = elseCond;
      return out;
    }
    if (def.group) {
      if (node.op === 'not') {
        if (node.children.length !== 1) throw new Error('「不满足」需要且只能包含 1 个条件');
        return { op: 'not', ...meta, item: buildCondition(node.children[0], ctx) };
      }
      if (!node.children.length) throw new Error(`「${def.label}」至少需要 1 个条件`);
      return { op: node.op, ...meta, items: node.children.map((c) => buildCondition(c, ctx)) };
    }
    return buildLeaf(node, ctx);
  }

  function buildConditionBranch(list, ctx, label) {
    if (!list.length) {
      if (label) throw new Error(`「${label}」分支至少需要 1 个条件`);
      return undefined;
    }
    if (list.length === 1) return buildCondition(list[0], ctx);
    return { op: 'and', items: list.map((item) => buildCondition(item, ctx)) };
  }

  function buildEffect(node, ctx) {
    try {
      const def = defOf('effect', node.op);
      if (!def) throw new Error('未知效果组件');
      if (!def.branches) return buildLeaf(node, ctx);
      if (node.kind !== 'effect') throw new Error('效果区只能放效果组件');
      const refs = buildNodeRefs(node, def, ctx);
      const meta = node.cid ? { cid: String(node.cid) } : {};
      const out = { op: 'if', ...meta, test: node.params.test !== 'false' };
      if (Object.keys(refs).length) out.refs = refs;
      out.then = (node.children || []).map((child) => buildEffect(child, ctx));
      const elseEffects = (node.elseChildren || []).map((child) => buildEffect(child, ctx));
      if (elseEffects.length) out.else = elseEffects;
      if (!out.then.length && !elseEffects.length) {
        throw new Error('条件效果至少需要一侧分支');
      }
      return out;
    } catch (error) {
      throw withNodeCid(node, error);
    }
  }

  function buildTrigger() {
    if (!getState().editing) throw new Error('没有正在编辑的触发器');
    const map = getMap();
    if (!map) throw new Error('没有地图');
    const ctx = ctxOf(map);
    if (!getState().cond.length) throw new Error('请至少添加一个条件');
    if (!getState().eff.length) throw new Error('请至少添加一个效果');
    const cond = getState().cond.map((n) => buildCondition(n, ctx));
    const when = cond.length === 1 ? cond[0] : { op: 'and', items: cond };
    const effects = getState().eff.map((n) => buildEffect(n, ctx));
    const ed = getState().editing;
    const base = ed.src ? JSON.parse(JSON.stringify(ed.src)) : {};
    delete base.class; // 旧地图的 class 字段在重新提交时去掉
    const trigger = { ...base, id: ed.id, when, effects };

    const priority = Number(ed.priority);
    trigger.priority = Number.isInteger(priority) ? priority : 0;

    if (ed.delay) {
      const amount = Number(ed.delay.amount);
      if (!Number.isInteger(amount) || amount <= 0) throw new Error('延迟数量需为正整数');
      if (ed.delay.unit !== 'intent' && ed.delay.unit !== 'turn' && ed.delay.unit !== 'round') {
        throw new Error('延迟单位非法');
      }
      trigger.delay = { amount, unit: ed.delay.unit };
    } else {
      delete trigger.delay;
    }

    // 「可重复使用」= 可跨事务再次触发，但同一事务内仍最多触发一次
    trigger.once = ed.onceMode === 'once';
    trigger.repeatable = false;
    return trigger;
  }

  // ==================== 文本 id 改名：提交时同步引用 ====================

  /** 收集本次提交里 show_text 文本 id 的变化（进入编辑时的 id → 当前 id） */
  function collectTextIdRenames() {
    const renames = new Map();
    for (const n of getState().eff) {
      if (n.op !== 'show_text' && n.op !== 'show_choice_text') continue;
      const from = String(n.textIdOrigin ?? '').trim();
      const to = String(n.params?.text_id ?? '').trim();
      if (!from || !to || from === to) continue;
      // 普通文本改到已有 id 视为引用；选项文本总是按改名同步旧引用
      if (n.op === 'show_text' && findTextDefinition(to, n)) continue;
      renames.set(from, to);
    }
    return renames;
  }

  function renameTextToken(text, renames) {
    return String(text).replace(/\{gamestate\.texts\.([^{}]+)\.(visible|option)\}/g, (token, id, field) =>
      renames.has(id) ? `{gamestate.texts.${renames.get(id)}.${field}}` : token,
    );
  }

  function applyTextIdRenamesToCondition(cond, renames) {
    if (!renames.size || !cond || typeof cond !== 'object') return;
    if ((cond.op === 'and' || cond.op === 'or') && Array.isArray(cond.items)) {
      cond.items.forEach((item) => applyTextIdRenamesToCondition(item, renames));
      return;
    }
    if (cond.op === 'not') {
      applyTextIdRenamesToCondition(cond.item, renames);
      return;
    }
    if (cond.op === 'if') {
      applyTextIdRenamesToCondition(cond.then, renames);
      if (cond.else) applyTextIdRenamesToCondition(cond.else, renames);
    }
    for (const ref of Object.values(cond.refs || {})) {
      if (ref && typeof ref === 'object' && ref.condition) {
        applyTextIdRenamesToCondition(ref.condition, renames);
      }
    }
    if (cond.op === 'state_assert' && typeof cond.path === 'string') {
      const prefix = 'gamestate.texts.';
      const suffix = cond.path.endsWith('.option') ? '.option' : cond.path.endsWith('.visible') ? '.visible' : '';
      if (suffix) {
        const id = cond.path.slice(prefix.length, -suffix.length);
        if (cond.path.startsWith(prefix) && renames.has(id)) {
          cond.path = `gamestate.texts.${renames.get(id)}${suffix}`;
        }
      }
    }
  }

  function applyTextIdRenamesToEffect(effect, renames) {
    if (!renames.size || !effect) return;
    if (effect.op === 'show_text' || effect.op === 'show_choice_text' || effect.op === 'hide_text') {
      if (typeof effect.text_id === 'string' && renames.has(effect.text_id)) {
        effect.text_id = renames.get(effect.text_id);
      }
    }
    if (effect.op === 'show_text' && typeof effect.text === 'string') {
      effect.text = renameTextToken(effect.text, renames);
    }
    if (effect.op === 'show_choice_text') {
      if (typeof effect.text === 'string') effect.text = renameTextToken(effect.text, renames);
      if (Array.isArray(effect.options)) {
        effect.options = effect.options.map((o) => renameTextToken(o, renames));
      }
    }
    if (effect.op === 'if') {
      for (const child of effect.then || []) applyTextIdRenamesToEffect(child, renames);
      for (const child of effect.else || []) applyTextIdRenamesToEffect(child, renames);
    }
    for (const ref of Object.values(effect.refs || {})) {
      if (ref && typeof ref === 'object' && ref.condition) {
        applyTextIdRenamesToCondition(ref.condition, renames);
      }
    }
  }

  function applyTextIdRenamesToTrigger(trigger, renames) {
    if (!renames.size || !trigger) return;
    applyTextIdRenamesToCondition(trigger.when, renames);
    for (const e of trigger.effects || []) applyTextIdRenamesToEffect(e, renames);
  }

  return {
    ctxOf,
    buildNodeRefs,
    buildLeaf,
    buildEffect,
    buildCondition,
    buildTrigger,
    collectEditorConditions,
    editorConditionFilterType,
    conditionCandidates,
    allConditionCandidates,
    boolConditionCandidates,
    collectTextIdRenames,
    renameTextToken,
    applyTextIdRenamesToCondition,
    applyTextIdRenamesToEffect,
    applyTextIdRenamesToTrigger,
  };
}
