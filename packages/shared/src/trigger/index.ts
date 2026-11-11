// 触发器 v4 内核入口。
// 约束：不 export ops/*；op 通过 spec/registry 汇总，避免外部直接依赖实现文件。
export * from './version.js';
export * from './model.js';
export * from './domains.js';
export * from './params.js';
export * from './serialize.js';
export * from './types/catalog.js';
export * from './types/order.js';
export * from './types/expr.js';
export * from './types/defaults.js';
export * from './types/param-type.js';
export * from './spec/registry.js';
export * from './validate/issues.js';
export * from './validate/context.js';
export * from './validate/instance.js';
