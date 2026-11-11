// 触发器模型版本：地图 JSON 的 trigger_schema_version 使用该值。
export const TRIGGER_MODEL_VERSION = 4 as const;
export type TriggerModelVersion = typeof TRIGGER_MODEL_VERSION;

/** 运行时/存档版本门禁：旧版本一律拒绝，要求新开局。 */
export function assertTriggerRuntimeVersion(version: number): void {
  if (version !== TRIGGER_MODEL_VERSION) {
    throw new Error(
      `触发器运行时版本 ${version} 不受支持，需要新开局（当前版本 ${TRIGGER_MODEL_VERSION}）`,
    );
  }
}
