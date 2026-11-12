// 链路验收用调试导入：占位触发器写入与宏资产导入，不承担宏管理方案。
import type { MacroDef, MapFileData, TriggerDefV4 } from '@dl/shared';
import { isTriggerMacroLogic } from '@dl/shared';

export type DebugImportResult<T> =
  | { ok: true; value: T }
  | { ok: false; message: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 解析占位触发器的 JSON 文本；只做写入前的最小形状检查。 */
export function parseTriggerJson(text: string): DebugImportResult<TriggerDefV4> {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return {
      ok: false,
      message: `JSON 解析失败：${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (!isRecord(raw)) return { ok: false, message: '触发器必须是 JSON 对象' };
  if (typeof raw.id !== 'string' || raw.id.trim() === '') {
    return { ok: false, message: '触发器缺少 id' };
  }
  if (!isRecord(raw.when)) return { ok: false, message: '触发器缺少 when 对象' };
  if (!Array.isArray(raw.effects)) return { ok: false, message: '触发器 effects 必须是数组' };
  return { ok: true, value: raw as unknown as TriggerDefV4 };
}

/** CP0-1：写入触发器并固定 v4 schema。 */
export function appendTriggerToMap(map: MapFileData, def: TriggerDefV4): void {
  map.trigger_schema_version = 4;
  map.triggers = [...(Array.isArray(map.triggers) ? map.triggers : []), def];
}

/**
 * CP0-2：把宏资产逻辑归一化为地图内嵌宏定义。
 * 宏设计器不维护 MacroDef.version，因此以资产版本作为 pin。
 */
export function normalizeImportedMacro(
  logic: unknown,
  assetVersion: number,
): DebugImportResult<MacroDef> {
  if (isTriggerMacroLogic(logic)) {
    return { ok: true, value: { ...logic.macro, version: assetVersion } };
  }
  if (isRecord(logic) && logic.schema_version === 1) {
    return { ok: false, message: '旧版组合资产，请新建宏' };
  }
  return { ok: false, message: '该素材不是触发器宏（需要 logic.schema_version = 2）' };
}

/** 按 id@version 去重后写入 map.macros；已存在返回 false。 */
export function mergeMacroIntoMap(map: MapFileData, macro: MacroDef): boolean {
  const list = Array.isArray(map.macros) ? map.macros : [];
  if (list.some((entry) => entry.id === macro.id && entry.version === macro.version)) return false;
  map.macros = [...list, macro];
  return true;
}
