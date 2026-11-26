// 参数槽模型：把"参数 → 类型 → 控件"收敛成唯一一份计算，供所有区域共用。
// 这里只做纯数据推导（无 React）；渲染由 ui/slot/ParamSlot 按 control 分派。
import type { LiteralValue, MapView, ParamDef, TypeId } from '@dl/shared';
import {
  domainOptions,
  getTypeDef,
  parseGenericTypeId,
  stateCompareValues,
  statePathOptions,
  statePathValueType,
  typeDefault,
} from '@dl/shared';
import type { EditorContext, EditorDoc, EditorNode, EditorParam } from '../../model/types';
import { literalTypeFor } from '../../model/param-types';
import { nodeCid } from '../../model/nodes';
import { nodeSummary } from '../../model/summary';
import { getWidget } from '../../../registry/widgets';
import { formatLiteral } from '../../../registry/display';

/** 主输入框的实现类别；picker 家族在主框里按标量文本/数字呈现，拾取入口在"…"菜单。 */
export type SlotControl = 'toggle' | 'number' | 'text' | 'select' | 'picker' | 'list' | 'none';

export type SlotValueKind = 'empty' | EditorParam['kind'];

export interface SlotOption {
  value: LiteralValue;
  label: string;
  group?: string;
  disabled?: boolean;
  meta?: Record<string, unknown>;
}

export interface SlotModel {
  node: EditorNode;
  param: ParamDef;
  path: string;
  /** 参数可接受类型（多类型参数取当前选中）。 */
  accepted: TypeId[];
  typeId?: TypeId;
  typeLabel: string;
  widget: string;
  control: SlotControl;
  /** 当前类型是否为 List<T>。 */
  listable: boolean;
  valueKind: SlotValueKind;
  context: EditorContext;
  doc: EditorDoc;
  mapView: MapView | null;
  disabled: boolean;
}

export interface SlotInput {
  node: EditorNode;
  param: ParamDef;
  path: string;
  value: EditorParam | undefined;
  accepted: TypeId[];
  context: EditorContext;
  doc: EditorDoc;
  mapView: MapView | null;
  disabled: boolean;
}

/** 控件类别：TypeDef.widget / ParamDef.widget 声明的 key → 实现类别。 */
export function controlOfWidget(widget: string | undefined): SlotControl {
  if (!widget) return 'text';
  const known = getWidget(widget)?.control;
  return (known as SlotControl | undefined) ?? 'text';
}

/** 参数值类型：字面量自带的 type 优先，否则取参数声明的选中类型。 */
export function slotTypeId(param: ParamDef, value: EditorParam | undefined, accepted: TypeId[]): TypeId | undefined {
  return literalTypeFor(param, value) ?? accepted[0];
}

/** 去掉 Any<E> 通配项后的真实类型：多类型参数的类型下拉只列这些。 */
export function concreteTypes(accepted: readonly TypeId[]): TypeId[] {
  return accepted.filter((type) => parseGenericTypeId(type)?.kind !== 'Any');
}

/** 域策略允许"域外新值"（如文本 id / 变量 id 可新建）：主框必须保持可输入。 */
export function isOpenDomain(policy: ParamDef['domainPolicy']): boolean {
  return policy === 'unrestricted' || policy === 'new' || policy === 'existingOrNew';
}

/** 参数显式接受的通配元素类型（Any<E> → E），供"任意"入口使用。 */
export function wildcardElements(accepted: readonly TypeId[]): TypeId[] {
  const elements: TypeId[] = [];
  for (const type of accepted) {
    const parsed = parseGenericTypeId(type);
    if (parsed?.kind === 'Any') elements.push(parsed.element);
  }
  return elements;
}

/** 当前类型是 Any<E> 时返回 E。 */
export function wildcardElementOf(typeId: TypeId | undefined): TypeId | undefined {
  if (!typeId) return undefined;
  const parsed = parseGenericTypeId(typeId);
  return parsed?.kind === 'Any' ? parsed.element : undefined;
}

/** 当前类型是否为 Any<E> 通配。 */
export function isWildcardType(typeId: TypeId | undefined): boolean {
  return wildcardElementOf(typeId) !== undefined;
}

/** 类型标签（多类型参数也显示当前类型）。 */
export function slotTypeLabel(typeId: TypeId | undefined): string {
  if (!typeId) return '—';
  return getTypeDef(typeId)?.label ?? typeId;
}

export function buildSlotModel(input: SlotInput): SlotModel {
  const typeId = slotTypeId(input.param, input.value, input.accepted);
  const type = typeId ? getTypeDef(typeId) : undefined;
  const widget = input.param.widget ?? type?.widget ?? 'text';
  const generic = typeId ? parseGenericTypeId(typeId) : null;
  return {
    node: input.node,
    param: input.param,
    path: input.path,
    accepted: input.accepted,
    typeId,
    typeLabel: slotTypeLabel(typeId),
    widget,
    control: controlOfWidget(widget),
    listable: generic?.kind === 'List',
    valueKind: input.value?.kind ?? 'empty',
    context: input.context,
    doc: input.doc,
    mapView: input.mapView,
    disabled: input.disabled,
  };
}

/** 下拉选项上限：超过则退回文本框（地块这类空间域常常很大）。 */
export const SELECT_LIMIT = 32;

/**
 * 枚举来源：类型静态 values 优先，其次类型声明域（地图势力等）。
 * 无地图时，状态路径回退到静态路径表；值引用回退到文档内 cid。
 * 返回 null 表示"没有枚举"，主框用文本输入。
 */
export function slotOptions(slot: SlotModel): SlotOption[] | null {
  const typeId = slot.typeId;
  if (!typeId) return null;
  const type = getTypeDef(typeId);
  if (!type) return null;
  // byPathType：比较算子按路径声明类型裁剪（ordered 类型才给大小比较）。
  const pathDomain = slot.param.domain;
  if (pathDomain?.kind === 'byPathType') {
    const pathValue = slot.node.params[pathDomain.key];
    const pathType =
      pathValue?.kind === 'literal' && typeof pathValue.value === 'string'
        ? statePathValueType(pathValue.value)
        : undefined;
    const compare = getTypeDef('compare');
    if (pathType && compare?.values) {
      const allowed = new Set(stateCompareValues(pathType));
      return compare.values
        .filter((entry) => allowed.has(String(entry.value)))
        .map((entry) => ({ value: entry.value, label: entry.label, group: entry.group }));
    }
  }
  if (type.shape === 'enum' && type.values && type.values.length > 0) {
    return type.values.map((entry) => ({
      value: entry.value,
      label: entry.label,
      group: entry.group,
    }));
  }
  if (typeId === 'statePath') {
    const options = slot.mapView ? slot.mapView.paths() : statePathOptions();
    return options.map((entry) => ({
      value: entry.value,
      label: entry.label,
      group: entry.group,
      meta: entry.meta,
    }));
  }
  if (typeId === 'valueCid') {
    const options = slot.doc.values
      .filter((node) => !!nodeCid(node))
      .map((node) => {
        const cid = nodeCid(node) as string;
        return { value: cid, label: `${cid} ${nodeSummary(slot.doc, node)}` };
      });
    return options.length > 0 ? options : null;
  }
  if (type.domainSource) {
    if (!slot.mapView) return null;
    // 地块是空间域：大图不物化选项，避免每次渲染枚举全部地块。
    if (typeId === 'tile') {
      const geo = slot.mapView.geometry();
      if (geo.rows * geo.columns > SELECT_LIMIT) return null;
    }
    const options = domainOptions(typeId, { map: slot.mapView, typeId });
    return options.length > 0
      ? options.map((entry) => ({
          value: entry.value,
          label: entry.label,
          group: entry.group,
          disabled: entry.disabled,
          meta: entry.meta,
        }))
      : null;
  }
  return null;
}

/** 当前值的展示文本（主框/悬浮信息共用）。 */
export function formatSlotValue(slot: SlotModel, value: LiteralValue | undefined): string {
  if (slot.typeId) return formatLiteral(slot.typeId, value ?? null);
  return value === undefined || value === null ? '—' : String(value);
}

const OFFSET_RE = /^([+-]?\d+)\s*[,，\s]\s*([+-]?\d+)$/;

/** relativeTile 文本：接受 "1,-1" / "+1, -1" / "Δ+1, -1"。 */
export function parseOffsetText(raw: string): { q: number; r: number } | undefined {
  const cleaned = raw.replace(/Δ/g, '').trim();
  const match = OFFSET_RE.exec(cleaned);
  if (!match) return undefined;
  const q = Number(match[1]);
  const r = Number(match[2]);
  return Number.isInteger(q) && Number.isInteger(r) ? { q, r } : undefined;
}

/**
 * 主框文本 → 字面量。返回 undefined 表示"当前输入还不合法"，调用方不提交。
 * 枚举接受 label 或 value；可空类型接受空串/无/null。
 */
export function parseSlotText(slot: SlotModel, raw: string): LiteralValue | undefined {
  const typeId = slot.typeId;
  if (!typeId) return undefined;
  const type = getTypeDef(typeId);
  if (!type) return undefined;
  if (type.shape === 'wildcard' || type.shape === 'list' || type.shape === 'unit') return undefined;

  const trimmed = raw.trim();
  if (typeId === 'relativeTile') return parseOffsetText(trimmed);
  if (type.nullable && (trimmed === '' || trimmed === '无' || trimmed === 'null')) return null;

  if (type.shape === 'enum') {
    const hit = type.values?.find(
      (entry) => String(entry.value) === trimmed || entry.label === trimmed,
    );
    return hit ? hit.value : undefined;
  }

  switch (type.runtimeType) {
    case 'number': {
      if (trimmed === '') return undefined;
      const value = Number(trimmed);
      return Number.isFinite(value) ? value : undefined;
    }
    case 'boolean':
      if (trimmed === 'true' || trimmed === '是') return true;
      if (trimmed === 'false' || trimmed === '否') return false;
      return undefined;
    case 'object':
      return undefined;
    default:
      return raw;
  }
}

/** 类型默认值：地形上下文使用地形默认（不再一律按地图取）。 */
export function slotDefaultValue(
  typeId: TypeId | undefined,
  context: EditorContext,
  mapView: MapView | null,
): LiteralValue {
  if (!typeId) return 0;
  return (
    typeDefault(typeId, {
      map: mapView ?? undefined,
      context: context === 'terrain' ? 'terrain' : 'map',
    }) ?? 0
  );
}

/** 主框宽度用的展示文本；值组件/参数洞由调用方改用各自的 chip 文本。 */
export function slotDisplayText(slot: SlotModel, value: EditorParam | undefined): string {
  if (!value || value.kind !== 'literal') return formatSlotValue(slot, undefined);
  return formatSlotValue(slot, value.value);
}
