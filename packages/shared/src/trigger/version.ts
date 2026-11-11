// 触发器模型版本：地图 JSON 的 trigger_schema_version 使用该值。
// P0 只建立常量，不接线；P2/P4 才替换现有 === 2 判断。
export const TRIGGER_MODEL_VERSION = 4 as const;
export type TriggerModelVersion = typeof TRIGGER_MODEL_VERSION;
