// 域与 resolver（§2.6）：类型驱动的可选值集合与存在性判断。
// MapView 是保存地图 + 编辑器草稿的只读合并视图；后端只提供保存后的地图。
import { getTypeDef } from './types/catalog.js';
import type { LiteralValue, TypeId } from './model.js';
import type { BoardGeometry } from '../game/coord.js';

export type DomainSourceKey =
  | 'map.seats'
  | 'map.teams'
  | 'map.flags'
  | 'map.terrains'
  | 'map.tiles'
  | 'map.triggers'
  | 'map.texts'
  | 'map.vars'
  | 'map.owners'
  | 'gamestate.paths'
  | 'editor.valueCids';

export interface DomainOption {
  value: LiteralValue;
  label: string;
  description?: string;
  group?: string;
  disabled?: boolean;
  warning?: string;
  meta?: Record<string, unknown>;
}

/** E14：具体合并 / 草稿 / 缓存由编辑器实现；这里只约定 resolver 读取的只读视图。 */
export interface MapView {
  seats(): DomainOption[];
  teams(): DomainOption[];
  flags(): DomainOption[];
  terrains(): DomainOption[];
  /** 地块选项；大地图由 picker 虚拟化，不使用 options() 物化全集 */
  tiles(): DomainOption[];
  triggers(): DomainOption[];
  texts(): DomainOption[];
  vars(): DomainOption[];
  valueCids(): DomainOption[];
  /** 静态 gamestate 路径表 */
  paths(): DomainOption[];
  /** 棋盘几何（行列/滚筒）；相对偏移换算用 */
  geometry(): BoardGeometry;
  /** tile 存在性判断必须 O(1) */
  containsTile(tile: number): boolean;
}

export interface DomainContext {
  map: MapView;
  typeId: TypeId;
  editing?: { triggerId?: string; path?: string; context: 'map' | 'terrain' };
}

export interface DomainSource {
  options(ctx: DomainContext): DomainOption[];
  contains(value: LiteralValue, ctx: DomainContext): boolean;
}

function sameValue(a: LiteralValue, b: LiteralValue): boolean {
  if (typeof a === 'object' || typeof b === 'object') {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return Object.is(a, b);
}

function fromMap(pick: (map: MapView) => DomainOption[]): DomainSource {
  return {
    options: (ctx) => pick(ctx.map),
    contains: (value, ctx) => pick(ctx.map).some((option) => sameValue(option.value, value)),
  };
}

export const DOMAIN_SOURCES: Readonly<Record<DomainSourceKey, DomainSource>> = {
  'map.seats': fromMap((map) => map.seats()),
  'map.teams': fromMap((map) => map.teams()),
  'map.flags': fromMap((map) => map.flags()),
  'map.terrains': fromMap((map) => map.terrains()),
  'map.tiles': {
    options: (ctx) => ctx.map.tiles(),
    contains: (value, ctx) =>
      typeof value === 'number' && Number.isInteger(value) && ctx.map.containsTile(value),
  },
  'map.triggers': fromMap((map) => map.triggers()),
  'map.texts': fromMap((map) => map.texts()),
  'map.vars': fromMap((map) => map.vars()),
  'map.owners': {
    options: (ctx) => [...ctx.map.seats(), { value: null, label: '无主/中立' }],
    contains: (value, ctx) =>
      value === null || ctx.map.seats().some((option) => sameValue(option.value, value)),
  },
  'gamestate.paths': fromMap((map) => map.paths()),
  'editor.valueCids': fromMap((map) => map.valueCids()),
};

export function getDomainSource(key: DomainSourceKey): DomainSource | undefined {
  return DOMAIN_SOURCES[key];
}

export function hasDomainSource(key: string): boolean {
  return key in DOMAIN_SOURCES;
}

/** 类型 → 域来源；没有 domainSource 的类型返回 undefined。 */
export function domainSourceOf(typeId: TypeId): DomainSourceKey | undefined {
  return getTypeDef(typeId)?.domainSource;
}

export function domainOptions(typeId: TypeId, ctx: DomainContext): DomainOption[] {
  const key = domainSourceOf(typeId);
  if (!key) return [];
  return DOMAIN_SOURCES[key].options({ ...ctx, typeId });
}

export function domainContains(typeId: TypeId, value: LiteralValue, ctx: DomainContext): boolean {
  const key = domainSourceOf(typeId);
  if (!key) return true;
  return DOMAIN_SOURCES[key].contains(value, { ...ctx, typeId });
}
