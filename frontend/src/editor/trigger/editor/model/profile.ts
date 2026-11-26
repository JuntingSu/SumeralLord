// EditorProfile：三宿主共享编辑器核心，差异集中在 profile 配置。
import type { ComponentFamily, LiteralValue, TriggerMacroDef, TypeId } from '@dl/shared';
import { getComponent } from '@dl/shared';
import {
  buildMacroDef,
  buildTriggerDef,
  validateMacroDoc,
  validateMapDoc,
  validateTerrainDoc,
  type MapValidationContext,
} from './to-shared';
import { buildComboInstance, validateComboInstanceDoc, type ComboValidationContext } from './combo-instance';
import type { EditorContext, EditorDoc, EditorIssue, HostMeta, MacroMeta, TriggerMeta } from './types';

export interface RelativeTile {
  q: number;
  r: number;
}

export interface RelativePickerOptions {
  anchor?: number;
  title?: string;
  /** 地图 profile 可显示真实地图背景；地形/宏只显示几何网格 */
  showMap?: boolean;
  /** 半径，默认 6 */
  radius?: number;
  /** 多选；返回 qr 列表 */
  multiple?: boolean;
  /** 打开时预选值 */
  value?: RelativeTile | RelativeTile[] | null;
  /** 中心格贴图（地形规则） */
  centerTexture?: string | null;
}

export interface ValueSelection {
  uid: string;
}

export interface PickerHost {
  pickTile(): Promise<number | null>;
  pickRelativeTile(opts?: RelativePickerOptions): Promise<RelativeTile | RelativeTile[] | null>;
  pickSeatOrder(): Promise<number[] | null>;
  pickPosition(): Promise<LiteralValue | null>;
  pickTextId(): Promise<string | null>;
  pickVarId(): Promise<string | null>;
  pickTriggerId(): Promise<string | null>;
  pickValue(accepted: TypeId[]): Promise<ValueSelection | null>;
}

export interface EditorProfile {
  context: EditorContext;
  families: ComponentFamily[];
  showConditionArea: boolean;
  showEffectArea: boolean;
  /** 宏 family=value 时的单值主体 */
  showValueBody: boolean;
  allowMacros: boolean;
  allowHole: boolean;
  allowSlotRef: boolean;
  allowNestedMacros: boolean;
  /** component 宏只能有一个效果根；undefined 表示不限 */
  maxEffects?: number;
  isOpAllowed(family: ComponentFamily, op: string): boolean;
  pickers: PickerHost;
  validate(doc: EditorDoc, meta: HostMeta): EditorIssue[];
  serialize(doc: EditorDoc, meta: HostMeta): unknown;
}

const ALL_FAMILIES: ComponentFamily[] = ['condition', 'effect', 'value'];

export interface MapProfileOptions extends MapValidationContext {
  pickers: PickerHost;
}

export function createMapProfile(options: MapProfileOptions): EditorProfile {
  return {
    context: 'map',
    families: ALL_FAMILIES,
    showConditionArea: true,
    showEffectArea: true,
    showValueBody: false,
    allowMacros: true,
    allowHole: false,
    allowSlotRef: false,
    allowNestedMacros: false,
    isOpAllowed: (family, op) => getComponent(family, op)?.allowedIn.includes('map') ?? false,
    pickers: options.pickers,
    validate: (doc, meta) => validateMapDoc(doc, meta as TriggerMeta, options),
    serialize: (doc, meta) => buildTriggerDef(doc, meta as TriggerMeta),
  };
}

export interface TerrainProfileOptions {
  pickers: PickerHost;
  /** 地形规则白名单；缺省沿用 allowedIn 的 terrain 标记 */
  extraWhitelist?: (family: ComponentFamily, op: string) => boolean;
}

export function createTerrainProfile(options: TerrainProfileOptions): EditorProfile {
  return {
    context: 'terrain',
    families: ALL_FAMILIES,
    showConditionArea: true,
    showEffectArea: true,
    showValueBody: false,
    allowMacros: false,
    allowHole: false,
    allowSlotRef: false,
    allowNestedMacros: false,
    isOpAllowed: (family, op) => {
      if (options.extraWhitelist && !options.extraWhitelist(family, op)) return false;
      return getComponent(family, op)?.allowedIn.includes('terrain') ?? false;
    },
    pickers: options.pickers,
    validate: (doc, meta) => validateTerrainDoc(doc, meta as TriggerMeta),
    serialize: (doc, meta) => buildTriggerDef(doc, meta as TriggerMeta),
  };
}

export function createMacroProfile(meta: MacroMeta, pickers: PickerHost): EditorProfile {
  return {
    context: 'macro',
    families: [meta.family],
    showConditionArea: meta.family === 'condition',
    showEffectArea: meta.family === 'effect',
    showValueBody: meta.family === 'value',
    allowMacros: true,
    allowHole: true,
    allowSlotRef: true,
    allowNestedMacros: true,
    ...(meta.kind === 'component' ? { maxEffects: 1 } : {}),
    isOpAllowed: (family, op) => getComponent(family, op)?.allowedIn.includes('map') ?? false,
    pickers,
    validate: (doc, macroMeta) => validateMacroDoc(doc, macroMeta as MacroMeta),
    serialize: (doc, macroMeta) => buildMacroDef(doc, macroMeta as MacroMeta),
  };
}

export interface ComboInstanceProfileOptions extends ComboValidationContext {
  pickers: PickerHost;
  macro: TriggerMacroDef;
}

/** 组合宏实例：条件区 / 效果区由 display 驱动，根结构不可增删。 */
export function createComboInstanceProfile(options: ComboInstanceProfileOptions): EditorProfile {
  return {
    context: 'map',
    families: ALL_FAMILIES,
    showConditionArea: false,
    showEffectArea: false,
    showValueBody: false,
    allowMacros: true,
    allowHole: false,
    allowSlotRef: false,
    allowNestedMacros: true,
    isOpAllowed: (family, op) => getComponent(family, op)?.allowedIn.includes('map') ?? false,
    pickers: options.pickers,
    validate: (doc, meta) => validateComboInstanceDoc(doc, (meta as TriggerMeta).id, options.macro, options),
    serialize: (doc, meta) => buildComboInstance(doc, (meta as TriggerMeta).id, options.macro),
  };
}
