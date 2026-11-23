// 编辑器侧地图视图：保存地图 + 当前编辑草稿合并后的 MapView。
import type { MapFileData, MapFullData, MapView, TriggerDefV4 } from '@dl/shared';
import { buildTriggerMapView } from '@dl/shared';

/** 把当前草稿触发器并入地图，再生成 11 域视图；不修改原地图。 */
export function buildEditorMapView(map: MapFileData, draft?: TriggerDefV4): MapView {
  const triggers = [...(map.triggers ?? [])];
  if (draft) {
    const index = triggers.findIndex((trigger) => trigger.id === draft.id);
    if (index >= 0) triggers[index] = draft;
    else triggers.push(draft);
  }
  const merged = {
    ...map,
    trigger_schema_version: 4,
    triggers,
  } as unknown as MapFullData;
  return buildTriggerMapView(merged).mapView;
}
