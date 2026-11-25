// 命令式 picker 请求：PickerHost 发 Promise，PickerModals 负责渲染。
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
  /** 输入方式选择：多个 picker 匹配同一参数位时使用。 */
  | {
      kind: 'choice';
      title?: string;
      options: Array<{ id: string; label: string; hint?: string }>;
      value?: string;
    };

type PickerResolver = (value: unknown) => void;

interface CurrentRequest {
  request: PickerRequest;
  resolve: PickerResolver;
}

let current: CurrentRequest | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

export function requestPicker(request: PickerRequest): Promise<unknown> {
  return new Promise((resolve) => {
    current?.resolve(null);
    current = { request, resolve };
    emit();
  });
}

export function getPickerRequest(): PickerRequest | null {
  return current?.request ?? null;
}

export function resolvePicker(value: unknown): void {
  const entry = current;
  current = null;
  emit();
  entry?.resolve(value);
}

export function subscribePicker(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
