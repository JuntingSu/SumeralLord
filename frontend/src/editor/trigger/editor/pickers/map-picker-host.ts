// 地图 profile 的 PickerHost：棋盘拾取 + 相对坐标 + 座次。
import type { MapView } from '@dl/shared';
import type { PickerHost, RelativeTile } from '../model/profile';
import { useMapTriggerSession } from '../state/map-session';
import { requestPicker, suspendPickers } from './modal-service';

export function createMapPickerHost(getMapView: () => MapView | null): PickerHost {
  return {
    async pickTile(): Promise<number | null> {
      const promise = useMapTriggerSession.getState().beginPickTile();
      // 遮罩会挡住画布点击：拾取期间临时隐藏弹窗，结束后恢复（弹窗内的草稿不丢）。
      suspendPickers(true);
      const onKey = (event: KeyboardEvent): void => {
        if (event.key === 'Escape') useMapTriggerSession.getState().cancelPick();
      };
      window.addEventListener('keydown', onKey, true);
      try {
        return await promise;
      } finally {
        window.removeEventListener('keydown', onKey, true);
        suspendPickers(false);
      }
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

    async pickSeatOrder(): Promise<number[] | null> {
      const seats = (getMapView()?.seats() ?? []).map((option) => Number(option.value));
      const value = await requestPicker({ kind: 'seatOrder', seats });
      return (value as number[] | null) ?? null;
    },

    async pickPosition(): Promise<null> {
      return null;
    },

    async pickTextId(): Promise<string | null> {
      const options = (getMapView()?.texts() ?? []).map((option) => ({
        value: String(option.value),
        label: option.label,
      }));
      const value = await requestPicker({ kind: 'list', title: '选择文本', options });
      return (value as string | null) ?? null;
    },

    async pickVarId(): Promise<string | null> {
      const options = (getMapView()?.vars() ?? []).map((option) => ({
        value: String(option.value),
        label: option.label,
      }));
      const value = await requestPicker({ kind: 'list', title: '选择变量', options });
      return (value as string | null) ?? null;
    },

    async pickTriggerId(): Promise<string | null> {
      const options = (getMapView()?.triggers() ?? []).map((option) => ({
        value: String(option.value),
        label: option.label,
      }));
      const value = await requestPicker({ kind: 'list', title: '选择触发器', options });
      return (value as string | null) ?? null;
    },

    async pickValue(): Promise<null> {
      return null;
    },
  };
}
