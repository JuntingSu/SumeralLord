// 参数槽里值组件的拖拽：拖出参数槽、拖进其它参数槽或游离值区。
// dataTransfer 只放组件快照；"从源参数槽摘下"的回调留在内存里，避免把 uid/key 透传到各处。
export const VALUE_REF_MIME = 'application/x-trigger-value-ref';

interface PendingDrag {
  token: string;
  detach: () => void;
}

let pending: PendingDrag | null = null;

/** 开始拖动某个参数槽里的值组件 */
export function beginValueDrag(
  event: DragEvent,
  comp: Record<string, unknown>,
  detach: () => void,
): void {
  const transfer = event.dataTransfer;
  if (!transfer) return;
  const token = Math.random().toString(36).slice(2);
  pending = { token, detach };
  transfer.effectAllowed = 'move';
  transfer.setData(VALUE_REF_MIME, JSON.stringify({ token, comp }));
  // 清空默认文本负载，避免浏览器把拖动当成文本拖放
  transfer.setData('text/plain', '');
}

export function readValueDrag(
  event: DragEvent,
): { token: string; comp: Record<string, unknown> } | null {
  const raw = event.dataTransfer?.getData(VALUE_REF_MIME);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { token?: unknown; comp?: unknown };
    if (typeof parsed.token !== 'string' || !parsed.comp || typeof parsed.comp !== 'object') {
      return null;
    }
    return { token: parsed.token, comp: parsed.comp as Record<string, unknown> };
  } catch {
    return null;
  }
}

/** 放下成功后，从源参数槽里摘掉该组件 */
export function consumeValueDrag(token: string): void {
  if (!pending || pending.token !== token) return;
  const detach = pending.detach;
  pending = null;
  detach();
}

/** 拖动结束（无论是否放下）都清理待定状态 */
export function endValueDrag(): void {
  pending = null;
}
