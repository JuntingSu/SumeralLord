// 素材类型的中文名：卡片、详情、筛选项共用一处，避免各页面文案漂移。
import type { AssetKind } from '@dl/shared';

export const ASSET_KIND_LABEL: Record<AssetKind, string> = {
  terrain: '地形',
  trigger_combo: '触发器组合',
};
