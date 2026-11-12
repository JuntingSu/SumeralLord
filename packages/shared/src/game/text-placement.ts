// 文本放置：屏幕方位或绑定到地块（互斥，二选一）；编辑器默认 screen + top-right。
// 事件链沿用旧版字段（frontend TriggerTextOverlay 依赖）。
/** 文本屏幕方位：上下左右 + 四角 + 居中 */
export const TEXT_SCREEN_POSITIONS = [
  'top',
  'center',
  'bottom',
  'left',
  'right',
  'top-left',
  'top-right',
  'bottom-left',
  'bottom-right',
] as const;

export type TextScreenPosition = (typeof TEXT_SCREEN_POSITIONS)[number];

export type TextPlacement =
  | { kind: 'screen'; position: TextScreenPosition }
  | { kind: 'tile'; tile: number };
