// 右栏检查器：地图 / 势力 / 地形 / 检查。
import type { MapFileData } from '@dl/shared';
import type { MapIssue } from '../core/validate';
import type { TerrainMetaMap } from '../core/terrain-display';
import type { InspectorTab } from '../store/editorStore';
import { Tabs } from './ui';
import { MapTab } from './tabs/MapTab';
import { PlayersTab } from './tabs/PlayersTab';
import { TerrainsTab } from './tabs/TerrainsTab';
import { CheckTab } from './tabs/CheckTab';

export interface ConfirmRequest {
  title: string;
  body: string;
  confirmLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
}

interface Props {
  map: MapFileData | null;
  mapVersion: number;
  terrainMeta: TerrainMetaMap;
  issues: MapIssue[];
  tab: InspectorTab;
  onTab: (tab: InspectorTab) => void;
  onOpenTerrains: () => void;
  onViewTerrain: (slot: number, assetId: string, version: number) => void;
  confirm: (request: ConfirmRequest) => void;
  setStatus: (text: string, kind?: 'ok' | 'error') => void;
}

export function Inspector({
  map,
  mapVersion,
  terrainMeta,
  issues,
  tab,
  onTab,
  onOpenTerrains,
  onViewTerrain,
  confirm,
  setStatus,
}: Props) {
  const errors = issues.filter((issue) => issue.level === 'error').length;
  const warnings = issues.length - errors;

  return (
    <aside className="nle-right" aria-label="地图检查器">
      <div className="panel-head">
        <span className="panel-title">
          <span className="cn">检查器</span>
        </span>
        <span className="panel-count">{map ? `${map.row}×${map.column}` : '—'}</span>
      </div>

      <Tabs
        className="nle-inspector-tabs"
        value={tab}
        onChange={onTab}
        items={[
          { value: 'map', label: '地图' },
          { value: 'players', label: '势力', count: map?.player_num ?? 0 },
          { value: 'terrains', label: '地形', count: map?.terrain_refs?.length ?? 0 },
          { value: 'check', label: '检查', count: errors + warnings },
        ]}
      />

      <div className="panel-scroll nle-inspector-body">
        {tab === 'map' ? (
          <MapTab map={map} />
        ) : tab === 'players' ? (
          <PlayersTab map={map} confirm={confirm} setStatus={setStatus} />
        ) : tab === 'terrains' ? (
          <TerrainsTab
            map={map}
            mapVersion={mapVersion}
            terrainMeta={terrainMeta}
            onOpenTerrains={onOpenTerrains}
            onViewTerrain={onViewTerrain}
            confirm={confirm}
            setStatus={setStatus}
          />
        ) : (
          <CheckTab map={map} issues={issues} />
        )}
      </div>
    </aside>
  );
}
