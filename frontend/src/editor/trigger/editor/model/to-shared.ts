// EditorDoc → shared v4：序列化、校验与 issue 路径映射。
import type {
  ComponentFamily,
  ComponentMacroDef,
  ComponentNode,
  ComponentNodeObject,
  MacroBodyNode,
  MacroBodyNodeObject,
  MacroDef,
  MacroInstance,
  MacroParamValue,
  MacroSlotValue,
  MapView,
  ParamValue,
  TriggerDefV4,
  ValidationIssue,
} from '@dl/shared';
import {
  findParam,
  flattenParamValues,
  getComponent,
  isMacroInstance,
  isParamActive,
  makeContext,
  validateMacroDef,
  validateTerrainRulesV4,
  validateTrigger,
} from '@dl/shared';
import { EditorBuildError } from './from-shared';
import {
  collectReferencedCids,
  findValueMaster,
  isComponentNode,
  effectNodes,
  isMacroNode,
  isSlotRef,
  walkDoc,
} from './nodes';
import type {
  EditorDoc,
  EditorIssue,
  EditorNode,
  EditorParam,
  EditorSlotValue,
  MacroMeta,
  TriggerMeta,
} from './types';

// ---------- EditorDoc → TriggerDefV4 ----------

interface ConvertOptions {
  componentCids: Set<string>;
  allowHole: boolean;
  allowSlotRef: boolean;
  stack: Set<string>;
  entry?: boolean;
}

function convertParam(doc: EditorDoc, param: EditorParam, opts: ConvertOptions): ParamValue {
  switch (param.kind) {
    case 'literal':
      return param.type
        ? { kind: 'literal', type: param.type, value: param.value }
        : { kind: 'literal', value: param.value };
    case 'modifier':
      return { kind: 'modifier', modifier: param.modifier };
    case 'patch':
    case 'args': {
      const fields: Record<string, ParamValue> = {};
      for (const [key, inner] of Object.entries(param.fields)) fields[key] = convertParam(doc, inner, opts);
      return { kind: param.kind, fields };
    }
    case 'value': {
      const master = isMacroNode(param.node) ? undefined : findValueMaster(doc, param.node.uid);
      const node = convertNode(doc, master ?? param.node, opts);
      return { kind: 'value', node };
    }
    case 'hole':
      throw new EditorBuildError('editor.hole', '地图/地形触发器不支持宏参数洞');
    case 'slotRef':
      throw new EditorBuildError('editor.slotRef', '地图/地形触发器不支持槽引用');
  }
}

function convertSlots(
  doc: EditorDoc,
  slots: Record<string, EditorSlotValue | undefined> | undefined,
  opts: ConvertOptions,
): Record<string, ComponentNode | ComponentNode[] | undefined> | undefined {
  if (!slots) return undefined;
  const out: Record<string, ComponentNode | ComponentNode[] | undefined> = {};
  for (const [key, value] of Object.entries(slots)) {
    if (value === undefined) continue;
    if (isSlotRef(value)) {
      if (!opts.allowSlotRef) throw new EditorBuildError('editor.slotRef', '地图/地形触发器不支持槽引用');
      throw new EditorBuildError('editor.slotRef', '宏实例的槽不能是槽引用');
    }
    if (Array.isArray(value)) out[key] = value.map((child) => convertNode(doc, child, opts));
    else out[key] = convertNode(doc, value, opts);
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function convertNode(doc: EditorDoc, node: EditorNode, opts: ConvertOptions): ComponentNode {
  const key = node.uid;
  if (opts.stack.has(key)) throw new EditorBuildError('editor.cycle', '值引用存在循环');
  opts.stack.add(key);
  try {
    if (isMacroNode(node)) {
      const params: Record<string, ParamValue> = {};
      for (const [k, param] of Object.entries(node.params)) params[k] = convertParam(doc, param, opts);
      const slots = convertSlots(doc, node.slots, opts);
      const macro: MacroInstance = {
        kind: 'macro',
        macroId: node.macroId,
        version: node.version,
        params,
      };
      if (slots) macro.slots = slots;
      return macro;
    }

    const params: Record<string, ParamValue> = {};
    const def = getComponent(node.family, node.op);
    // activeWhen 未激活的参数不落库（如 cmp=changed 时的预期值），否则校验会报 param_inactive。
    const flat = flattenParamValues(node.params as unknown as Record<string, ParamValue>);
    for (const [k, param] of Object.entries(node.params)) {
      const paramDef = def ? findParam(def, k) : undefined;
      if (def && paramDef && !isParamActive(paramDef, def, flat)) continue;
      params[k] = convertParam(doc, param, opts);
    }
    const slots = convertSlots(doc, node.slots, opts);
    const out: ComponentNodeObject = { op: node.op, params };
    if (node.cid && !opts.entry && !opts.componentCids.has(node.cid)) out.cid = node.cid;
    if (slots) out.slots = slots;
    return out;
  } finally {
    opts.stack.delete(key);
  }
}

/** 序列化触发器；条件为空或含非法宏参数时抛 EditorBuildError。 */
export function buildTriggerDef(doc: EditorDoc, meta: TriggerMeta): TriggerDefV4 {
  if (doc.conditionSlot) {
    throw new EditorBuildError('editor.slot_unsupported', '地图/地形触发器不支持插槽占位');
  }
  if (!doc.condition) throw new EditorBuildError('editor.missing_condition', '条件区为空，请先创建根条件');
  const componentCids = collectReferencedCids(doc);
  const base: ConvertOptions = {
    componentCids,
    allowHole: false,
    allowSlotRef: false,
    stack: new Set(),
  };
  const when = convertNode(doc, doc.condition, base);
  const effects = effectNodes(doc).map((effect) => convertNode(doc, effect, base));

  const components: Array<{ cid: string; node: ComponentNode }> = [];
  for (const cid of componentCids) {
    const master = doc.values.find((node) => !isMacroNode(node) && node.cid === cid);
    if (!master) continue;
    const node = convertNode(doc, master, { ...base, entry: true });
    if (!isMacroInstance(node)) delete node.cid;
    components.push({ cid, node });
  }

  const def: TriggerDefV4 = {
    id: meta.id,
    when,
    effects,
    priority: meta.priority,
    once: meta.once,
    repeatable: meta.repeatable,
  };
  if (meta.delay) def.delay = { ...meta.delay };
  if (components.length > 0) def.components = components;
  return def;
}

// ---------- EditorDoc → MacroDef ----------

function convertMacroParam(doc: EditorDoc, param: EditorParam, opts: ConvertOptions): MacroParamValue {
  switch (param.kind) {
    case 'literal':
      return param.type
        ? { kind: 'literal', type: param.type, value: param.value }
        : { kind: 'literal', value: param.value };
    case 'modifier':
      return { kind: 'modifier', modifier: param.modifier };
    case 'hole':
      return { kind: 'hole', name: param.name };
    case 'slotRef':
      return { kind: 'slotRef', name: param.name };
    case 'patch':
    case 'args': {
      const fields: Record<string, MacroParamValue> = {};
      for (const [key, inner] of Object.entries(param.fields)) {
        fields[key] = convertMacroParam(doc, inner, opts);
      }
      return { kind: param.kind, fields };
    }
    case 'value': {
      const master = isMacroNode(param.node) ? undefined : findValueMaster(doc, param.node.uid);
      const node = convertMacroNode(doc, master ?? param.node, opts);
      return { kind: 'value', node };
    }
  }
}

function convertMacroSlots(
  doc: EditorDoc,
  slots: Record<string, EditorSlotValue | undefined> | undefined,
  opts: ConvertOptions,
): Record<string, MacroSlotValue> {
  const out: Record<string, MacroSlotValue> = {};
  for (const [key, value] of Object.entries(slots ?? {})) {
    if (value === undefined) continue;
    if (isSlotRef(value)) out[key] = { kind: 'slotRef', name: value.name };
    else if (Array.isArray(value)) out[key] = value.map((child) => convertMacroNode(doc, child, opts));
    else out[key] = convertMacroNode(doc, value, opts);
  }
  return out;
}

export function convertMacroNode(doc: EditorDoc, node: EditorNode, opts: ConvertOptions): MacroBodyNode {
  const key = node.uid;
  if (opts.stack.has(key)) throw new EditorBuildError('editor.cycle', '值引用存在循环');
  opts.stack.add(key);
  try {
    if (isMacroNode(node)) {
      const params: Record<string, MacroParamValue> = {};
      for (const [k, param] of Object.entries(node.params)) params[k] = convertMacroParam(doc, param, opts);
      const slots = convertMacroSlots(doc, node.slots, opts);
      return {
        kind: 'macro',
        macroId: node.macroId,
        version: node.version,
        params,
        ...(Object.keys(slots).length > 0 ? { slots } : {}),
      };
    }
    const params: Record<string, MacroParamValue> = {};
    for (const [k, param] of Object.entries(node.params)) params[k] = convertMacroParam(doc, param, opts);
    const slots = convertMacroSlots(doc, node.slots, opts);
    const out: MacroBodyNodeObject = { op: node.op, params };
    if (node.cid) out.cid = node.cid;
    if (Object.keys(slots).length > 0) out.slots = slots;
    return out;
  } finally {
    opts.stack.delete(key);
  }
}

function macroBodyRoot(doc: EditorDoc, meta: MacroMeta): EditorNode {
  if (meta.family === 'condition') {
    if (!doc.condition) throw new EditorBuildError('editor.macro_empty', '宏主体为空');
    return doc.condition;
  }
  if (meta.family === 'effect') {
    const root = effectNodes(doc)[0];
    if (!root) throw new EditorBuildError('editor.macro_empty', '宏主体为空');
    return root;
  }
  const root = doc.values[0];
  if (!root) throw new EditorBuildError('editor.macro_empty', '宏主体为空');
  return root;
}

/** 序列化组件的宏（component / fragment）；触发器宏走 buildTriggerMacroDef。 */
export function buildMacroDef(doc: EditorDoc, meta: MacroMeta): MacroDef {
  if (meta.kind === 'trigger') {
    throw new EditorBuildError('editor.macro_kind', '触发器组合宏请使用组合宏编辑器');
  }
  const opts: ConvertOptions = {
    componentCids: new Set(),
    allowHole: true,
    allowSlotRef: true,
    stack: new Set(),
  };
  let body: MacroBodyNode | MacroBodyNode[];
  if (meta.kind === 'component') {
    body = convertMacroNode(doc, macroBodyRoot(doc, meta), opts);
  } else {
    const nodes = effectNodes(doc);
    if (nodes.length === 0) throw new EditorBuildError('editor.macro_empty', '宏主体为空');
    body = nodes.map((node) => convertMacroNode(doc, node, opts));
  }
  const def: ComponentMacroDef = {
    id: meta.id.trim() || 'macro',
    schemaVersion: meta.schemaVersion || 1,
    version: meta.version || 1,
    kind: meta.kind,
    family: meta.family,
    slots: meta.slots.map((slot) => ({ ...slot })),
    body,
    display: { label: meta.display.label, template: meta.display.template.map((segment) => ({ ...segment })) },
  };
  if (meta.holeDefaults && Object.keys(meta.holeDefaults).length > 0) {
    def.holeDefaults = { ...meta.holeDefaults };
  }
  return def;
}

// ---------- issue 映射 ----------

function severityOf(source: ValidationIssue['severity']): 'error' | 'warning' {
  return source === 'error' ? 'error' : 'warning';
}

interface PathEntry {
  path: string;
  uid: string;
}

function buildPathIndex(doc: EditorDoc): PathEntry[] {
  const entries: PathEntry[] = [];
  const seen = new Set<string>();

  const add = (path: string, uid: string): void => {
    entries.push({ path, uid });
  };

  const visit = (node: EditorNode, path: string): void => {
    if (seen.has(`${path}:${node.uid}`)) return;
    seen.add(`${path}:${node.uid}`);
    add(path, node.uid);
    add(`${path}.cid`, node.uid);
    for (const [key, param] of Object.entries(node.params)) {
      const base = `${path}.params.${key}`;
      add(base, node.uid);
      if (param.kind === 'value') {
        const master = isMacroNode(param.node) ? undefined : findValueMaster(doc, param.node.uid);
        visit(master ?? param.node, base);
      } else if (param.kind === 'patch' || param.kind === 'args') {
        for (const [field, inner] of Object.entries(param.fields)) {
          const fieldPath = `${base}.${field}`;
          add(fieldPath, node.uid);
          if (inner.kind === 'value') {
            const master = isMacroNode(inner.node) ? undefined : findValueMaster(doc, inner.node.uid);
            visit(master ?? inner.node, fieldPath);
          }
        }
      }
    }
    for (const [name, value] of Object.entries(node.slots ?? {})) {
      if (!value) continue;
      const base = `${path}.slots.${name}`;
      if (isSlotRef(value)) continue;
      if (Array.isArray(value)) {
        value.forEach((child, index) => visit(child, `${base}.${index}`));
      } else {
        add(base, value.uid);
        visit(value, base);
      }
    }
  };

  if (doc.condition) visit(doc.condition, 'when');
  effectNodes(doc).forEach((node, index) => visit(node, `effects.${index}`));

  const cids = collectReferencedCids(doc);
  for (const cid of cids) {
    const master = doc.values.find((node) => !isMacroNode(node) && node.cid === cid);
    if (master) visit(master, `components.${cid}`);
  }

  return entries.sort((a, b) => b.path.length - a.path.length);
}

function paramPathOf(key: string, rest: string): string | undefined {
  if (rest.startsWith('.params.')) return rest.slice('.params.'.length);
  if (rest === '.cid') return 'cid';
  if (rest === '') {
    const marker = key.lastIndexOf('.params.');
    if (marker >= 0) return key.slice(marker + '.params.'.length);
    if (key.endsWith('.cid')) return 'cid';
  }
  return undefined;
}

/** 把 shared ValidationIssue 映射到 EditorIssue（nodeUid/paramPath）。 */
export function mapTriggerIssues(
  issues: readonly ValidationIssue[],
  doc: EditorDoc,
  triggerId: string,
): EditorIssue[] {
  const index = buildPathIndex(doc);
  const prefix = `${triggerId}.`;
  return issues.map((issue) => {
    const base: EditorIssue = {
      code: issue.code,
      severity: severityOf(issue.severity),
      message: issue.message,
    };
    if (!issue.path) return { ...base, global: true };
    const path = issue.path.startsWith(prefix) ? issue.path.slice(prefix.length) : issue.path;
    for (const entry of index) {
      if (path !== entry.path && !path.startsWith(`${entry.path}.`)) continue;
      const rest = path.slice(entry.path.length);
      const paramPath = paramPathOf(entry.path, rest);
      return {
        ...base,
        nodeUid: entry.uid,
        ...(paramPath ? { paramPath } : {}),
      };
    }
    return { ...base, global: true };
  });
}

// ---------- 三个 profile 的校验 ----------

export interface MapValidationContext {
  mapView: MapView;
  triggerIds: string[];
  textIds: string[];
  varIds: string[];
  macros: MacroDef[];
}

export function validateMapDoc(doc: EditorDoc, meta: TriggerMeta, ctx: MapValidationContext): EditorIssue[] {
  let def: TriggerDefV4;
  try {
    def = buildTriggerDef(doc, meta);
  } catch (error) {
    return [buildErrorIssue(error)];
  }
  const issues = validateTrigger(
    def,
    makeContext({
      context: 'map',
      map: ctx.mapView,
      triggerIds: ctx.triggerIds,
      textIds: ctx.textIds,
      varIds: ctx.varIds,
      macros: ctx.macros,
    }),
  );
  return mapTriggerIssues(issues, doc, meta.id);
}

export function validateTerrainDoc(doc: EditorDoc, meta: TriggerMeta): EditorIssue[] {
  let def: TriggerDefV4;
  try {
    def = buildTriggerDef(doc, meta);
  } catch (error) {
    return [buildErrorIssue(error)];
  }
  const issues = validateTerrainRulesV4([def]);
  return mapTriggerIssues(issues, doc, meta.id);
}

export function validateMacroDoc(doc: EditorDoc, meta: MacroMeta): EditorIssue[] {
  let def: MacroDef;
  try {
    def = buildMacroDef(doc, meta);
  } catch (error) {
    return [buildErrorIssue(error)];
  }
  const issues = validateMacroDef(def);
  const opUid = new Map<string, string>();
  walkDoc(doc, (node) => {
    if (isComponentNode(node) && !opUid.has(node.op)) opUid.set(node.op, node.uid);
  });
  return issues.map((issue) => {
    const base: EditorIssue = {
      code: issue.code,
      severity: severityOf(issue.severity),
      message: issue.message,
    };
    const uid = issue.path ? opUid.get(issue.path) : undefined;
    return uid ? { ...base, nodeUid: uid } : { ...base, global: true };
  });
}

function buildErrorIssue(error: unknown): EditorIssue {
  if (error instanceof EditorBuildError) {
    return { code: error.code, severity: 'error', message: error.message, global: true };
  }
  return {
    code: 'editor.build',
    severity: 'error',
    message: error instanceof Error ? error.message : String(error),
    global: true,
  };
}

/** 供 UI 判断组件族（宏节点需要宏表）。 */
export function effectiveFamily(node: EditorNode, macros: readonly MacroDef[]): ComponentFamily {
  if (isComponentNode(node)) return node.family;
  const def = macros.find((macro) => macro.id === node.macroId && macro.version === node.version);
  return def && def.kind !== 'trigger' ? def.family : 'effect';
}

/** 值库 master 的 cid → 节点。 */
export function valueMastersByCid(doc: EditorDoc): Map<string, EditorNode> {
  const out = new Map<string, EditorNode>();
  for (const node of doc.values) {
    if (isComponentNode(node) && node.cid) out.set(node.cid, node);
  }
  return out;
}
