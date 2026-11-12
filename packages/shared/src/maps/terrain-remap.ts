// 地图自定义地形引用的删除/归一化：槽位重编号 + 棋盘地形 + 触发器地形值同步。
// 只处理静态字面量；值组件里的“当前值”等动态求值结果无法预知，保持原样。
import { TERRAIN, TERRAIN_SLOT_MIN, type MapFileData } from '../types.js';
import type { ComponentNode, ComponentNodeObject, ParamValue } from '../trigger/model.js';
import { flattenParamValues } from '../trigger/params.js';
import { getComponent } from '../trigger/spec/registry.js';
import { parseStatePathTemplate } from '../trigger/state-paths.js';
import { walkComponent } from '../trigger/validate/context.js';

export interface TerrainUsage {
  /** 使用该槽位的地块数 */
  tiles: number;
  /** 引用该槽位的地图触发器数 */
  triggers: number;
}

type NumMapper = (value: number) => number;
type NumVisitor = (value: number) => void;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 删除槽位后的值映射：等于删除槽位→平原，后续槽位 -1 */
export function remapTerrainValue(value: number, removedSlot: number): number {
  if (value === removedSlot) return TERRAIN.PLAIN;
  if (value > removedSlot) return value - 1;
  return value;
}

function pathKindIsTerrain(path: unknown): boolean {
  if (typeof path !== 'string') return false;
  return parseStatePathTemplate(path)?.kind === 'terrain';
}

/** 重写字面量（数字或数字列表）；值组件由 walkComponent 单独递归。 */
function remapLiteral(value: ParamValue, mapper: NumMapper, visit: NumVisitor | undefined): void {
  if (value.kind !== 'literal') return;
  if (typeof value.value === 'number') {
    visit?.(value.value);
    value.value = mapper(value.value);
    return;
  }
  if (Array.isArray(value.value)) {
    value.value = value.value.map((item) => {
      if (typeof item !== 'number') return item;
      visit?.(item);
      return mapper(item);
    });
  }
}

/** 判断参数是否承载地形值（静态 terrain 类型，或 state_assert 的地形路径预期值）。 */
function isTerrainParam(node: ComponentNodeObject, key: string, flat: Record<string, ParamValue>): boolean {
  const def =
    getComponent('condition', node.op) ??
    getComponent('effect', node.op) ??
    getComponent('value', node.op);
  if (!def) return false;
  const param = def.params.find((entry) => entry.key === key);
  if (!param) return false;
  if (param.type.kind === 'static' && param.type.accepted.includes('terrain')) return true;
  if (node.op === 'state_assert' && key === 'value') {
    const path = flat.path;
    return path?.kind === 'literal' && pathKindIsTerrain(path.value);
  }
  return false;
}

function processNode(node: ComponentNodeObject, mapper: NumMapper, visit: NumVisitor | undefined): void {
  if (!node.params || typeof node.params !== 'object') return;
  const flat = flattenParamValues(node.params);
  for (const [key, value] of Object.entries(flat)) {
    if (isTerrainParam(node, key, flat)) remapLiteral(value, mapper, visit);
  }
}

/** 遍历触发器内的 when / effects / 组件表（含 patch、args、值组件与 slot 嵌套）。 */
function processTrigger(trigger: unknown, mapper: NumMapper, visit: NumVisitor | undefined): void {
  if (!isRecord(trigger)) return;
  const id = typeof trigger.id === 'string' ? trigger.id : '';
  const visitRoot = (node: ComponentNode, path: string): void => {
    walkComponent(node, path, (component) => processNode(component, mapper, visit));
  };
  if (isRecord(trigger.when)) visitRoot(trigger.when as unknown as ComponentNode, `${id}.when`);
  if (Array.isArray(trigger.effects)) {
    trigger.effects.forEach((effect, index) => {
      if (!isRecord(effect)) return;
      visitRoot(effect as unknown as ComponentNode, `${id}.effects.${index}`);
    });
  }
  if (Array.isArray(trigger.components)) {
    for (const entry of trigger.components) {
      if (!isRecord(entry) || !isRecord(entry.node)) continue;
      const cid = typeof entry.cid === 'string' ? entry.cid : '';
      visitRoot(entry.node as unknown as ComponentNode, `${id}.components.${cid}`);
    }
  }
}

/** 统计某槽位在地图中的使用量 */
export function collectTerrainUsage(map: MapFileData, slot: number): TerrainUsage {
  let tiles = 0;
  for (const tile of map.battlefield) if (tile[0] === slot) tiles += 1;
  let triggers = 0;
  for (const trigger of map.triggers ?? []) {
    let used = false;
    processTrigger(trigger, (v) => v, (v) => {
      if (v === slot) used = true;
    });
    if (used) triggers += 1;
  }
  return { tiles, triggers };
}

/** 删除某槽位引用：槽位重编号、棋盘替换为平原、触发器地形字面量同步 */
export function deleteTerrainRef(map: MapFileData, slot: number): TerrainUsage {
  const usage = collectTerrainUsage(map, slot);
  const refs = map.terrain_refs ?? [];
  const nextRefs = refs
    .filter((ref) => ref.slot !== slot)
    .map((ref) => (ref.slot > slot ? { ...ref, slot: ref.slot - 1 } : ref))
    .sort((a, b) => a.slot - b.slot);
  if (nextRefs.length > 0) map.terrain_refs = nextRefs;
  else delete map.terrain_refs;

  for (const tile of map.battlefield) tile[0] = remapTerrainValue(tile[0], slot);
  for (const trigger of map.triggers ?? []) {
    processTrigger(trigger, (v) => remapTerrainValue(v, slot), undefined);
  }
  return usage;
}

/**
 * 归一化 terrain_refs：按槽位排序并压紧为 64..64+N-1，同时重映射棋盘与触发器。
 * 用于加载手改地图或旧数据，保证“删除后整体 -1”语义始终成立。
 */
export function normalizeTerrainRefs(map: MapFileData): void {
  const refs = map.terrain_refs;
  if (!refs || refs.length === 0) {
    delete map.terrain_refs;
    return;
  }
  const sorted = [...refs].sort((a, b) => a.slot - b.slot);
  const mapping = new Map<number, number>();
  sorted.forEach((ref, index) => {
    mapping.set(ref.slot, TERRAIN_SLOT_MIN + index);
  });
  const identity = sorted.every((ref) => mapping.get(ref.slot) === ref.slot);
  map.terrain_refs = sorted.map((ref) => {
    const slot = mapping.get(ref.slot)!;
    return slot === ref.slot ? ref : { ...ref, slot };
  });
  if (identity) return;
  for (const tile of map.battlefield) {
    const next = mapping.get(tile[0]);
    if (next !== undefined) tile[0] = next;
  }
  for (const trigger of map.triggers ?? []) {
    processTrigger(trigger, (v) => mapping.get(v) ?? v, undefined);
  }
}
