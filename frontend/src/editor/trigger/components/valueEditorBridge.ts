// 老版值组件编辑器的 React 桥接：复用 legacy/valueeditor.js 的 openConfig/renderSlot 数据协议。
import ValueEditor, { setValueEditorRoot } from '../../legacy/valueeditor';
import StatePaths, { type LegacyStatePathDef } from '../../legacy/statepaths';
import * as ValueModel from '../../legacy/trigger-value-model';
import { useEditorStore } from '../../store/editorStore';
import { defaultPathArg, mapStateCtx } from '../helpers';
import { useTriggerWorkspace, triggerRuntime } from '../workspace-store';
import type { TriggerWorkspaceEnv, TriggerWorkspaceState } from '../workspace-context';
import { comboParamTypeFitsSlot } from '../param-types';
import type { PickKind } from '../pick-rules';

type LegacyValueEditor = {
  openConfig: (opts: Record<string, unknown>) => void;
  summary: (value: unknown, data: Record<string, unknown>) => string;
  PATH_CATEGORY_ORDER: string[];
  PATH_CATEGORY_LABELS: Record<string, string>;
  pathCategoriesOf: (def: LegacyStatePathDef) => string[];
  pathShortLabel: (def: LegacyStatePathDef, category: string) => string;
};

const VE = ValueEditor as unknown as LegacyValueEditor;

export const PATH_CATEGORY_ORDER = VE.PATH_CATEGORY_ORDER;
export const PATH_CATEGORY_LABELS = VE.PATH_CATEGORY_LABELS;
export const pathCategoriesOf = (def: LegacyStatePathDef): string[] => VE.pathCategoriesOf(def);
export const pathShortLabel = (def: LegacyStatePathDef, category: string): string =>
  VE.pathShortLabel(def, category);

let activeEnv: TriggerWorkspaceEnv | null = null;

/** 由地图版 / 组合版 host 在挂载时设置；老版 DOM 值编辑器靠它取当前工作区 */
export function setActiveTriggerEnv(env: TriggerWorkspaceEnv | null): void {
  activeEnv = env;
}

const WORKSPACE = (): TriggerWorkspaceState =>
  (activeEnv?.store.getState() ?? useTriggerWorkspace.getState()) as TriggerWorkspaceState;
const RUNTIME = () => activeEnv?.runtime ?? triggerRuntime;
const RELAXED = () => !!activeEnv?.relaxed;

function MAP() {
  if (activeEnv?.relaxed) return null;
  return useEditorStore.getState().map;
}

function comboParams(): Array<{ id: string; name: string; type: string }> {
  const params = WORKSPACE()?.params;
  return Array.isArray(params) ? params : [];
}

function paramOf(paramId: string) {
  return comboParams().find((p) => p.id === paramId) ?? null;
}

function mapCtx() {
  const model = RUNTIME().model;
  return mapStateCtx(MAP() as never, model.collectTextIds, model.collectVarIds);
}

function pickKindOf(type: string): PickKind {
  switch (type) {
    case 'tile':
      return 'board.tile';
    case 'terrain':
      return 'board.terrain';
    case 'tileStrength':
      return 'board.strength';
    case 'force':
      return 'list.force';
    case 'trigger':
      return 'list.trigger';
    case 'textId':
    case 'text':
      return 'list.text';
    case 'varId':
    case 'var':
      return 'list.var';
    default:
      return 'none';
  }
}

function fitControl(el: HTMLElement, text: string): void {
  const pw = Math.min(6, Math.max(2, String(text ?? '').length));
  el.style.setProperty('--pw', String(pw));
}

/** 供老版 openConfig 使用的字面量控件工厂。allowEmpty：地块/势力参数允许留空。 */
export function literalControl(
  kind: string,
  value: unknown,
  onChange: (next: unknown) => void,
  opts: { allowEmpty?: boolean } = {},
): HTMLElement {
  const allowEmpty = !!opts.allowEmpty;
  const map = MAP();
  const seats = [...(map?.player_list || [])].sort((a, b) => a.seat - b.seat);
  let el: HTMLInputElement | HTMLSelectElement;
  const textish = (): void => {
    el = document.createElement('input');
    el.type = 'text';
    (el as HTMLInputElement).value = value === undefined || value === null ? '' : String(value);
    el.addEventListener('input', () => onChange((el as HTMLInputElement).value));
  };

  if (kind === 'bool') {
    el = document.createElement('select');
    el.innerHTML = '<option value="true">是</option><option value="false">否</option>';
    el.value = value === false ? 'false' : 'true';
    el.addEventListener('change', () => onChange(el.value === 'true'));
  } else if (kind === 'terrain') {
    el = document.createElement('select');
    el.innerHTML =
      '<option value="0">平原</option><option value="1">据点</option><option value="3">海洋</option>' +
      '<option value="4">山地</option><option value="5">虚空</option>';
    el.value = String(value ?? 0);
    el.addEventListener('change', () => onChange(Number(el.value)));
  } else if (kind === 'phase') {
    el = document.createElement('select');
    el.innerHTML =
      '<option value="PREPARE">准备</option><option value="ACTION">行动</option>' +
      '<option value="ADD_POINT">加点</option><option value="END">结束</option>';
    el.value = String(value || 'ACTION');
    el.addEventListener('change', () => onChange(el.value));
  } else if (kind === 'difficulty') {
    el = document.createElement('select');
    el.innerHTML =
      '<option value="1">简单</option><option value="2">普通</option>' +
      '<option value="3">困难</option><option value="255">休闲</option>';
    el.value = String(value ?? 1);
    el.addEventListener('change', () => onChange(Number(el.value)));
  } else if (kind === 'operator') {
    el = document.createElement('select');
    el.innerHTML = ['+', '-', '*', '/', '=']
      .map((v) => `<option value="${v}">${v}</option>`)
      .join('');
    el.value = String(value || '+');
    el.addEventListener('change', () => onChange(el.value));
  } else if (kind === 'seat' || kind === 'force' || kind === 'owner') {
    if (RELAXED()) {
      textish();
      return el!;
    }
    el = document.createElement('select');
    el.innerHTML =
      (allowEmpty ? '<option value="">—</option>' : '') +
      seats.map((s) => `<option value="${s.seat}">P${s.seat}</option>`).join('') +
      (kind === 'seat' || kind === 'owner' ? '<option value="player">玩家</option>' : '') +
      (kind === 'owner' ? '<option value="">无主</option>' : '');
    el.value = value === undefined ? (seats[0] ? String(seats[0].seat) : '') : String(value);
    el.addEventListener('change', () => {
      const v = el.value;
      onChange(v === '' ? null : v === 'player' ? 'player' : Number(v));
    });
  } else if (
    kind === 'text' ||
    kind === 'trigger' ||
    kind === 'var' ||
    kind === 'textValue' ||
    kind === 'placement'
  ) {
    textish();
    return el!;
  } else {
    el = document.createElement('input');
    el.type = 'number';
    el.min = '0';
    el.step = '1';
    (el as HTMLInputElement).value =
      value === undefined || value === null ? (allowEmpty ? '' : '0') : String(value);
    el.addEventListener('input', () => {
      const raw = (el as HTMLInputElement).value;
      onChange(raw === '' && allowEmpty ? '' : Number(raw));
    });
  }
  el.className = 'trg-value-literal';
  fitControl(
    el,
    el.tagName === 'SELECT'
      ? (el as HTMLSelectElement).selectedOptions[0]?.textContent || el.value
      : (el as HTMLInputElement).value,
  );
  return el;
}

function renderValueSources(
  excludeComp: Record<string, unknown> | undefined,
  excludeIndex?: number,
): HTMLElement | null {
  const entries = WORKSPACE().freeValues;
  const data = valueEditorData();
  const visible = entries
    .map((comp, index) => ({ comp, index }))
    .filter(({ comp, index }) => comp !== excludeComp && index !== excludeIndex);
  if (!visible.length) return null;
  const box = document.createElement('div');
  box.className = 'trg-value-sources';
  const label = document.createElement('span');
  label.className = 'trg-value-sources-label';
  label.textContent = '游离值组件（拖入参数槽）';
  box.appendChild(label);
  for (const { comp, index } of visible) {
    const chip = document.createElement('span');
    chip.className = 'trg-value-chip';
    chip.dataset.mode = String(ValueModel.modeOf(comp) || 'state');
    chip.dataset.uid = String(index);
    chip.textContent = ValueModel.summary(comp, data);
    chip.title = '拖入参数槽';
    chip.draggable = true;
    chip.addEventListener('dragstart', (e) => {
      e.dataTransfer?.setData('text/plain', `ve:${index}`);
    });
    box.appendChild(chip);
  }
  return box;
}

function peekValueDrop(raw: string): Record<string, unknown> | null {
  if (!raw.startsWith('ve:')) return null;
  const index = Number(raw.slice(3));
  return (WORKSPACE().freeValues[index] as Record<string, unknown>) || null;
}

function takeValueDrop(raw: string): void {
  if (!raw.startsWith('ve:')) return;
  const index = Number(raw.slice(3));
  WORKSPACE().removeFreeValue(index);
}

export function valueEditorData(excludeFreeIndex?: number): Record<string, unknown> {
  const workspace = WORKSPACE();
  const runtime = RUNTIME();
  const model = runtime.model;
  const build = runtime.build;
  const helpers = runtime.paramsHelper;
  const ctx = mapCtx();
  return {
    statePathDefs: () => StatePaths.DEFS,
    resolveStatePath: (path: unknown) => {
      const parsed = StatePaths.parse(String(path || ''));
      return parsed ? { template: parsed.def.template, args: parsed.args } : null;
    },
    stateKindOk: (stateKind: string, kind: string) => helpers.refStateKindOk(stateKind, kind),
    filterType: (kind: string) => helpers.refFilterType(kind),
    isListKind: (kind: string) => helpers.isListRefKind(kind),
    conditionCandidates: (type: string) => build.conditionCandidates(type),
    allConditionCandidates: () =>
      (build.collectEditorConditions() as Array<Record<string, unknown>>).filter(
        (node) => node.cid && build.editorConditionFilterType(node),
      ),
    boolConditionCandidates: () =>
      (build.boolConditionCandidates() as Array<Record<string, unknown>>).filter((node) => node.cid),
    conditionTypeOf: (cid: string) => {
      const node = (build.collectEditorConditions() as Array<Record<string, unknown>>).find(
        (n) => n.cid === cid,
      );
      return node ? build.editorConditionFilterType(node) : null;
    },
    vars: () => [...model.collectVarIds()],
    paramTypeOf: (paramId: string) => paramOf(paramId)?.type ?? null,
    paramNameOf: (paramId: string) => paramOf(paramId)?.name ?? paramId,
    paramTypeOk: (paramId: string, kind: string) => {
      const param = paramOf(paramId);
      return !!param && comboParamTypeFitsSlot(param.type, kind);
    },
    defaultArg: (kind: string) => defaultPathArg(kind, ctx as never),
    pathLabel: (path: string) => {
      const def =
        StatePaths.DEFS.find((d) => d.template === path) ||
        StatePaths.parse(String(path || ''))?.def;
      return def ? def.label : String(path || '');
    },
    literalControl,
    showMenu: () => undefined,
    armPick: (opts: Record<string, unknown>) => {
      if (RELAXED()) {
        workspace.setHint('组合编辑器没有地图拾取，请直接填写');
        return;
      }
      const kind = pickKindOf(String(opts.type || ''));
      if (kind === 'none') return;
      workspace.armPick(kind, String(opts.label || ''), (v) => {
        (opts.onValue as ((value: unknown) => void) | undefined)?.(v);
        workspace.cancelPick();
        (opts.onSettled as (() => void) | undefined)?.();
      });
    },
    resetHint: () => workspace.setHint(workspace.editing ? `正在编辑「${workspace.editing.id}」` : ''),
    peekValueDrop,
    takeValueDrop,
    // 槽里被替换下来的值组件转存游离值区
    parkValue: (comp: Record<string, unknown>) =>
      WORKSPACE().addFreeValue(JSON.parse(JSON.stringify(comp)) as Record<string, unknown>),
    renderValueSources: (comp: Record<string, unknown> | undefined) =>
      renderValueSources(comp, excludeFreeIndex),
    rerender: () => WORKSPACE().bump(),
    toast: (message: string, kind?: string) => workspace.setHint(message, kind === 'error'),
  };
}

export interface OpenLegacyValueConfigOptions {
  value: Record<string, unknown>;
  kind: string;
  allowAny?: boolean;
  allowList?: boolean;
  allowed?: string[] | null;
  depth?: number;
  freeKindFilter?: boolean;
  listKindChoices?: Array<[string, string]>;
  literalArgs?: boolean;
  /** 点「确认」时把编辑后的值组件写回（不传则沿用老行为：直接改传入对象） */
  onCommit?: (comp: Record<string, unknown>) => void;
  /** 正在编辑的游离值下标：从“游离值组件”条里排除自己 */
  excludeFreeIndex?: number;
}

export const FREE_LIST_KINDS: Array<[string, string]> = [
  ['tileList', '地块'],
  ['seatList', '座次'],
  ['intList', '数字'],
];

export function freeValueKind(comp: Record<string, unknown>): string {
  const mode = ValueModel.modeOf(comp) || 'state';
  const data = valueEditorData();
  if (mode === 'variable') return 'int';
  if (mode === 'list') return String(comp.listKind || 'tileList');
  if (mode === 'assert') return ValueModel.assertListType(comp, data) || 'tile';
  if (mode === 'param') {
    return String((data.paramTypeOf as (id: string) => string | null)(String(comp.paramId)) || 'int');
  }
  if (mode === 'condition') {
    const build = RUNTIME().build;
    const node = (build.collectEditorConditions() as Array<Record<string, unknown>>).find(
      (n) => n.cid === comp.cid,
    );
    return (node && build.editorConditionFilterType(node)) || 'tile';
  }
  if (mode === 'state' || mode === 'before') {
    const def =
      StatePaths.DEFS.find((d) => d.template === comp.path) ||
      StatePaths.parse(String(comp.path || ''))?.def;
    return def?.kind || 'int';
  }
  return 'int';
}

export function openFreeValueConfig(index: number): void {
  const workspace = WORKSPACE();
  const comp = workspace.freeValues[index] as Record<string, unknown> | undefined;
  if (!comp) return;
  const mode = ValueModel.modeOf(comp) || 'state';
  // 参数占位不可在值编辑器里配置；名称/类型/映射都在第三区维护
  if (mode === 'param') return;
  if (mode === 'boolRef' || mode === 'boolCond') {
    workspace.openBoolEditor({ kind: 'free', index }, comp);
    return;
  }
  openLegacyValueConfig({
    value: comp,
    excludeFreeIndex: index,
    onCommit: (next) => WORKSPACE().updateFreeValue(index, next),
    kind: freeValueKind(comp),
    allowAny: true,
    allowList: true,
    allowed: null,
    depth: 0,
    freeKindFilter: ['state', 'before', 'condition', 'assert'].includes(mode)
      ? false
      : undefined,
    listKindChoices: mode === 'list' ? FREE_LIST_KINDS : undefined,
  });
}

/** 按老版 createFreeValueEntry 的规则创建游离值默认结构。 */
export function createFreeValue(mode: string): Record<string, unknown> | null {
  const data = valueEditorData();
  let kind = 'int';
  if (mode === 'list') {
    kind = 'tileList';
  } else if (mode === 'assert') {
    kind = 'tile';
  } else if (mode === 'condition') {
    const candidates = (data.allConditionCandidates as () => Array<Record<string, unknown>>)();
    const candidate = candidates[0];
    if (!candidate) {
      WORKSPACE().setHint('没有可用于引用的筛选条件', true);
      return null;
    }
    kind =
      String(
        (data.conditionTypeOf as (cid: string) => string | null)(String(candidate.cid)) || 'tile',
      );
  } else if (mode === 'variable') {
    if (!(data.vars as () => string[])().length) {
      WORKSPACE().setHint('该触发器没有数字变量', true);
      return null;
    }
  } else if (mode === 'boolRef' || mode === 'boolCond') {
    kind = 'bool';
  }
  const comp = ValueModel.createDefault(
    mode,
    kind,
    { depth: 0, allowAny: true, allowList: true, allowed: null },
    data,
  ) as Record<string, unknown> | null;
  if (!comp) {
    WORKSPACE().setHint('无法创建该值组件', true);
    return null;
  }
  if (mode === 'list') comp.listKind = kind;
  return comp;
}

export function openLegacyValueConfig(opts: OpenLegacyValueConfigOptions): void {
  // 「任意」没有可配置内容，点击不弹窗
  if (ValueModel.modeOf(opts.value) === 'any') return;
  const root = document.querySelector('.new-map-editor') as Element | null;
  setValueEditorRoot(root);
  // 在副本上编辑：点「确认」才写回，取消/关闭即丢弃
  const draft = JSON.parse(JSON.stringify(opts.value)) as Record<string, unknown>;
  VE.openConfig({
    ...opts,
    value: draft,
    data: valueEditorData(opts.excludeFreeIndex),
    closeOnEscape: false,
    onConfirm: (comp: Record<string, unknown>) => opts.onCommit?.(comp),
  });
}

export function valueSummary(value: Record<string, unknown> | undefined): string {
  if (!value) return '';
  return ValueModel.summary(value, valueEditorData());
}
