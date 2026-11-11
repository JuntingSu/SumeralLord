// 地图自定义地形引用的删除/归一化：槽位重编号 + 棋盘地形 + 触发器地形值同步。
// 仅处理静态字面量；动态“当前值”引用（{ gamestate } / { ref }）无法预知，保持原样。
import { TERRAIN, TERRAIN_SLOT_MIN, type MapFileData } from '../types.js';
import { parseStatePathTemplate } from '../game/trigger/state.js';
import { EFFECT_PARAM_SPECS } from '../game/trigger/params.js';
import type { TriggerEffect } from '../game/trigger/types.js';
import { isConditionExprValueRef } from '../game/trigger/values.js';
import { forEachEffect } from '../game/trigger/walk.js';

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

/** 遍历/重写参数值组件（list / assert / 嵌套 list） */
function processValueRef(
  ref: unknown,
  mapper: NumMapper,
  visit: NumVisitor | undefined,
  terrainValue: boolean,
): void {
  if (!isRecord(ref)) return;
  if (isConditionExprValueRef(ref)) {
    processCondition(ref.condition, mapper, visit);
    return;
  }
  if (Array.isArray(ref.list)) {
    for (let i = 0; i < ref.list.length; i += 1) {
      const item = ref.list[i];
      if (typeof item === 'number') {
        visit?.(item);
        ref.list[i] = mapper(item);
      } else {
        processValueRef(item, mapper, visit, terrainValue);
      }
    }
    return;
  }
  if (isRecord(ref.assert)) {
    const assert = ref.assert;
    const isTerrain = pathKindIsTerrain(assert.path);
    if (isTerrain && typeof assert.value === 'number') {
      visit?.(assert.value);
      assert.value = mapper(assert.value);
    }
    if (isRecord(assert.args)) {
      for (const arg of Object.values(assert.args)) processValueRef(arg, mapper, visit, false);
    }
  }
  // { gamestate } / { ref } / 具体值：不处理
  void terrainValue;
}

function processRefs(
  refs: unknown,
  terrainKeys: ReadonlySet<string>,
  mapper: NumMapper,
  visit: NumVisitor | undefined,
): void {
  if (!isRecord(refs)) return;
  for (const [key, raw] of Object.entries(refs)) {
    if (terrainKeys.has(key) && typeof raw === 'number') {
      visit?.(raw);
      refs[key] = mapper(raw);
      continue;
    }
    processValueRef(raw, mapper, visit, terrainKeys.has(key));
  }
}

function processCondition(c: unknown, mapper: NumMapper, visit: NumVisitor | undefined): void {
  if (!isRecord(c) || typeof c.op !== 'string') return;
  switch (c.op) {
    case 'and':
    case 'or':
      if (Array.isArray(c.items)) {
        for (const item of c.items) processCondition(item, mapper, visit);
      }
      break;
    case 'not':
      processCondition(c.item, mapper, visit);
      break;
    case 'if':
      processRefs(c.refs, new Set(), mapper, visit);
      processCondition(c.then, mapper, visit);
      if (c.else !== undefined) processCondition(c.else, mapper, visit);
      break;
    case 'state_assert': {
      const isTerrain = pathKindIsTerrain(c.path);
      if (isTerrain && typeof c.value === 'number') {
        visit?.(c.value);
        c.value = mapper(c.value);
      }
      if (isTerrain) processRefs(c.refs, new Set(['value']), mapper, visit);
      else processRefs(c.refs, new Set(), mapper, visit);
      break;
    }
    default:
      processRefs(c.refs, new Set(), mapper, visit);
      break;
  }
}

function processTrigger(
  trigger: unknown,
  mapper: NumMapper,
  visit: NumVisitor | undefined,
): void {
  if (!isRecord(trigger)) return;
  processCondition(trigger.when, mapper, visit);
  if (!Array.isArray(trigger.effects)) return;
  forEachEffect(trigger.effects as TriggerEffect[], (effect) => {
    if (!isRecord(effect)) return;
    const spec = EFFECT_PARAM_SPECS[effect.op];
    const terrainKeys = new Set<string>();
    if (spec) {
      for (const [key, param] of Object.entries(spec)) {
        if (param.kind === 'terrain') terrainKeys.add(key);
      }
    }
    // set_terrain 的 terrain 可能是字面量；有 refs.terrain 时由 processRefs 处理组件
    if (effect.op === 'set_terrain') {
      const hasTerrainRef =
        isRecord(effect.refs) && Object.prototype.hasOwnProperty.call(effect.refs, 'terrain');
      if (!hasTerrainRef && typeof effect.terrain === 'number') {
        visit?.(effect.terrain);
        effect.terrain = mapper(effect.terrain);
      }
    }
    processRefs(effect.refs, terrainKeys, mapper, visit);
  });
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
