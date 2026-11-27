// 简单列表页共用的 Tailwind 类字符串。
// 页面外壳（header + 返回链接 + 卡片）在 10 余个页面里逐字重复，
// 抽成常量避免改配色时要逐页搜索替换；不抽组件是为了不改变现有 DOM 结构。
export const PAGE_SHELL = 'min-h-screen bg-slate-900 text-white';
export const PAGE_HEADER =
  'flex items-center justify-between border-b border-slate-700 px-6 py-3';
export const PAGE_TITLE = 'text-lg font-bold';
export const PAGE_MAIN = 'mx-auto max-w-4xl px-6 py-6';
export const BTN_BACK =
  'rounded bg-slate-700 px-3 py-1 text-sm text-slate-200 hover:bg-slate-600';
export const BTN_SECONDARY =
  'rounded bg-slate-700 px-4 py-2 text-sm text-slate-200 hover:bg-slate-600';
export const BTN_PRIMARY = 'rounded bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-500';
export const ALERT_ERROR = 'mb-4 rounded bg-red-900/50 px-3 py-2 text-sm text-red-200';
