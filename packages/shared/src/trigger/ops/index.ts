// op 汇总入口：具体 import 与 BUILTIN_COMPONENTS 由 scripts/gen-op-index.mjs
// 扫描 condition/effect/value 目录后生成到 generated.ts，新增 op 无需改这里。
export { BUILTIN_COMPONENTS } from './generated.js';
