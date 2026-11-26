// 命令式 picker 请求：可嵌套的请求栈 + 棋盘拾取期间的临时挂起。
// PickerModals 按栈渲染（栈顶在最上层），因此从文本 picker 内部再开拾取器不会丢掉草稿。
import type { RelativeTile } from '../model/profile';

export type PickerRequest =
  | {
      kind: 'relative';
      title?: string;
      value?: RelativeTile | RelativeTile[] | null;
      radius?: number;
      multiple?: boolean;
      anchor?: number;
      centerTexture?: string | null;
    }
  | { kind: 'seatOrder'; title?: string; seats: number[]; value?: number[] }
  | { kind: 'list'; title: string; options: Array<{ value: string; label: string }>; value?: string }
  /** 相对偏移数值输入。 */
  | { kind: 'offset'; title?: string; value?: RelativeTile | null; anchor?: number }
  /** 文本模板编辑：文本输入 + gamestate 变量插入。 */
  | { kind: 'text'; title?: string; value: string }
  /** 输入方式选择：多个 picker 匹配同一参数位时使用。 */
  | {
      kind: 'choice';
      title?: string;
      options: Array<{ id: string; label: string; hint?: string }>;
      value?: string;
    };

export interface PickerEntry {
  id: number;
  request: PickerRequest;
}

type PickerResolver = (value: unknown) => void;

interface StackEntry extends PickerEntry {
  resolve: PickerResolver;
}

const stack: StackEntry[] = [];
const listeners = new Set<() => void>();
let seq = 0;
let suspended = false;

function emit(): void {
  for (const listener of listeners) listener();
}

/** 压入一个 picker 请求；resolve 时按栈逐层退出。 */
export function requestPicker(request: PickerRequest): Promise<unknown> {
  return new Promise((resolve) => {
    seq += 1;
    stack.push({ id: seq, request, resolve });
    emit();
  });
}

export function getPickerStack(): readonly PickerEntry[] {
  return stack.map(({ id, request }) => ({ id, request }));
}

/** 栈顶请求；没有时为 null。 */
export function getPickerRequest(): PickerRequest | null {
  return stack.length > 0 ? stack[stack.length - 1].request : null;
}

/** 关闭栈顶请求，下层请求自动恢复（嵌套拾取器）。 */
export function resolvePicker(value: unknown): void {
  const entry = stack.pop();
  if (!entry) return;
  emit();
  entry.resolve(value);
}

/** 棋盘拾取期间临时隐藏弹窗：遮罩会挡住画布点击，草稿仍保留在组件里。 */
export function suspendPickers(next: boolean): void {
  if (suspended === next) return;
  suspended = next;
  emit();
}

export function pickersSuspended(): boolean {
  return suspended;
}

export function subscribePicker(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
