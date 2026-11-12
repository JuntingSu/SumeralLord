// 地图 JSON 工具：前后端共用（目录加载、保存接口、PVE 导入）。
// 与原 backend/src/maps/catalog.ts 的实现保持一致；stripJsonComments 允许地图文件带 // 行注释。
import { TERRAIN, TERRAIN_SLOT_MAX, TERRAIN_SLOT_MIN, TILE_OWNER } from '../types.js';
import type { MapFullData } from '../types.js';
import { buildTriggerMapView } from '../trigger/map-view.js';
import { validateDocumentV4 } from '../trigger/validate/instance.js';
import type { TriggerDocumentV4 } from '../trigger/validate/instance.js';
import type { ValidationIssue } from '../trigger/model.js';

/** 剥离 // 行注释（字符串内的 // 不受影响） */
export function stripJsonComments(raw: string): string {
  let out = '';
  let inString = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (inString) {
      out += ch;
      if (ch === '"') inString = false;
      else if (ch === '\\') {
        out += raw[i + 1] ?? '';
        i++;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === '/' && raw[i + 1] === '/') {
      while (i < raw.length && raw[i] !== '\n') i++;
      out += '\n';
      continue;
    }
    out += ch;
  }
  return out;
}

const TERRAIN_VALUES = new Set<number>([
  TERRAIN.PLAIN,
  TERRAIN.CITY,
  TERRAIN.OCEAN,
  TERRAIN.MOUNTAIN,
  TERRAIN.VOID,
]);

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function isInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v);
}

/** 自定义地形素材 id：t_ + 8 位小写字母数字 */
const TERRAIN_REF_ID_RE = /^t_[a-z0-9]{8}$/;

/** 校验 terrain_refs；返回槽位集合，非法返回 null。槽位必须从 64 起连续。 */
export function validateTerrainRefs(raw: unknown): Set<number> | null {
  if (raw === undefined) return new Set();
  if (!Array.isArray(raw) || raw.length > TERRAIN_SLOT_MAX - TERRAIN_SLOT_MIN + 1) return null;
  const slots = new Set<number>();
  for (const entry of raw) {
    if (!isRecord(entry)) return null;
    const slot = entry.slot;
    const assetId = entry.asset_id;
    const version = entry.version;
    if (!isInt(slot) || slot < TERRAIN_SLOT_MIN || slot > TERRAIN_SLOT_MAX) return null;
    if (typeof assetId !== 'string' || !TERRAIN_REF_ID_RE.test(assetId)) return null;
    if (!isInt(version) || version < 1) return null;
    if (slots.has(slot)) return null;
    slots.add(slot);
  }
  for (let i = 0; i < raw.length; i += 1) {
    if (!slots.has(TERRAIN_SLOT_MIN + i)) return null;
  }
  return slots;
}

/** v4 触发校验入口：返回带 path/message 的 issue，供保存接口给出可操作错误。 */
export function validateMapTriggerIssues(raw: unknown): ValidationIssue[] {
  if (raw === null || typeof raw !== 'object') return [];
  const map = raw as MapFullData;
  if (!Array.isArray(map.triggers) && map.triggers !== undefined) {
    return [
      {
        code: 'trigger.instance.triggers_shape',
        message: 'triggers 必须是数组',
        path: 'triggers',
        severity: 'error',
        source: 'instance',
      },
    ];
  }
  if ((map.triggers?.length ?? 0) > 0 && map.trigger_schema_version !== 4) {
    return [
      {
        code: 'trigger.instance.schema_version',
        message: `触发器地图必须使用 trigger_schema_version = 4（当前 ${String(map.trigger_schema_version)}），旧图需作者用新编辑器重新保存`,
        path: 'trigger_schema_version',
        severity: 'error',
        source: 'instance',
      },
    ];
  }
  const context = buildTriggerMapView(map);
  const document: TriggerDocumentV4 = {
    trigger_schema_version: map.trigger_schema_version,
    triggers: map.triggers,
    value_library: map.value_library,
    macros: map.macros,
  };
  return validateDocumentV4(document, {
    context: 'map',
    map: context.mapView,
    triggerIds: context.triggerIds,
    textIds: context.textIds,
    varIds: context.varIds,
    macros: map.macros,
  });
}

/** 地图结构校验（目录加载与保存接口共用）：返回 true 表示通过 */
export function validateMapData(raw: unknown): boolean {
  if (raw === null || typeof raw !== 'object') return false;
  const m = raw as Record<string, unknown>;
  if (
    typeof m.title !== 'string' ||
    typeof m.row !== 'number' ||
    !Number.isInteger(m.row) ||
    m.row <= 0 ||
    typeof m.column !== 'number' ||
    !Number.isInteger(m.column) ||
    m.column <= 0 ||
    typeof m.player_num !== 'number' ||
    !Array.isArray(m.player_list) ||
    (m.player_list as unknown[]).length === 0 ||
    m.player_num !== (m.player_list as unknown[]).length ||
    !Array.isArray(m.battlefield) ||
    (m.battlefield as unknown[]).length !== m.row * m.column
  ) {
    return false;
  }
  const seats = new Set<number>();
  for (const p of m.player_list as Record<string, unknown>[]) {
    if (
      typeof p.name !== 'string' ||
      typeof p.team !== 'number' ||
      typeof p.computer !== 'number' ||
      typeof p.seat !== 'number' ||
      typeof p.flag !== 'number' ||
      p.seat < 1 ||
      p.seat > 127
    ) {
      return false;
    }
    seats.add(p.seat);
  }
  if (seats.size !== (m.player_list as unknown[]).length) return false;
  const customSlots = validateTerrainRefs(m.terrain_refs);
  if (!customSlots) return false;
  const terrainValues = new Set<number>([...TERRAIN_VALUES, ...customSlots]);
  for (const entry of m.battlefield as unknown[]) {
    const tile = entry as unknown[];
    if (!Array.isArray(tile) || tile.length !== 3 || !tile.every((v) => typeof v === 'number' && Number.isInteger(v))) {
      return false;
    }
    const [terrain, owner, strength] = tile as [number, number, number];
    if (
      !terrainValues.has(terrain) ||
      !(owner === TILE_OWNER.EMPTY || owner === TILE_OWNER.BLOCKER || owner === TILE_OWNER.WILD || (owner >= 1 && owner <= 127)) ||
      strength < 0
    ) {
      return false;
    }
  }
  if (m.trigger_schema_version !== undefined && !isInt(m.trigger_schema_version)) {
    return false;
  }
  if (m.triggers !== undefined && !Array.isArray(m.triggers)) return false;
  if (m.value_library !== undefined && !Array.isArray(m.value_library)) return false;
  if (m.macros !== undefined && !Array.isArray(m.macros)) return false;
  return validateMapTriggerIssues(m).every((item) => item.severity !== 'error');
}
