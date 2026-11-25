// 地形 profile 的 PickerHost：只用相对坐标几何棋盘，无地图拾取。
import type { PickerHost, RelativeTile } from '../model/profile';
import { requestPicker } from './modal-service';

export function createTerrainPickerHost(hostOptions: { centerTexture?: string | null } = {}): PickerHost {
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
        centerTexture: options?.centerTexture ?? hostOptions.centerTexture ?? null,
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
