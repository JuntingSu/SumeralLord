// 宏 profile 的 PickerHost：仅几何相对坐标；地图域选择降级为 null。
import type { PickerHost, RelativeTile } from '../model/profile';
import { requestPicker } from './modal-service';

export function createMacroPickerHost(): PickerHost {
  return {
    async pickTile(): Promise<null> {
      return null;
    },
    async pickRelativeTile(options): Promise<RelativeTile | RelativeTile[] | null> {
      const value = await requestPicker({
        kind: 'relative',
        title: options?.title ?? '相对位置',
        radius: options?.radius ?? 6,
        multiple: options?.multiple,
        value: options?.value,
        anchor: options?.anchor,
        centerTexture: options?.centerTexture,
      });
      return (value as RelativeTile | RelativeTile[] | null) ?? null;
    },
    async pickSeatOrder(): Promise<null> {
      return null;
    },
    async pickPosition(): Promise<null> {
      return null;
    },
    async pickTextId(): Promise<null> {
      return null;
    },
    async pickVarId(): Promise<null> {
      return null;
    },
    async pickTriggerId(): Promise<null> {
      return null;
    },
    async pickValue(): Promise<null> {
      return null;
    },
  };
}
