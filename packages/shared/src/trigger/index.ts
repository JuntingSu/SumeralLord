// 触发器 v4 内核入口。
// 约束：不 export ops/*；op 通过 spec/registry 汇总，避免外部直接依赖实现文件。
export * from './version.js';
export * from './model.js';
export * from './domains.js';
export * from './gamestate.js';
export * from './map-view.js';
export * from './params.js';
export * from './param-relation.js';
export * from './serialize.js';
export * from './runtime/context.js';
export * from './runtime/resolve.js';
export * from './runtime/quantify.js';
export * from './runtime/values.js';
export * from './runtime/conditions.js';
export * from './runtime/effects.js';
export * from './runtime/expand.js';
export * from './types/catalog.js';
export * from './types/order.js';
export * from './types/expr.js';
export * from './types/defaults.js';
export * from './types/param-type.js';
export * from './spec/registry.js';
export * from './macro/expand.js';
export * from './macro/expand-triggers.js';
export * from './macro/validate.js';
export * from './validate/issues.js';
export * from './validate/context.js';
export * from './validate/instance.js';
// 编辑器与文本展示只需要路径选项/格式化与类型推导；其余 state-paths 符号暂不导出，避免包根膨胀。
export {
  PHASE_LABELS,
  statePathOptions,
  stateArgTypeId,
  statePathArgTypes,
  statePathValueKind,
  statePathValueType,
  stateCompareValues,
  formatStateText,
  stateTextToken,
  parseStateTextTokens,
  type StateTextTokenInfo,
} from './state-paths.js';
