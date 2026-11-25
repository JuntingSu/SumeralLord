// 右栏「地形」页签：当前地图引用的自定义地形资产。
import { useMemo } from 'react';
import { collectTerrainUsage } from '@dl/shared';
import type { MapFileData } from '@dl/shared';
import type { TerrainMetaMap } from '../../core/terrain-display';
import { useEditorStore } from '../../store/editorStore';
import { Icon } from '../../trigger/macro-editor/Icon';
import { EmptyState } from '../ui';
import type { ConfirmRequest } from '../Inspector';

interface Props {
  map: MapFileData | null;
  mapVersion: number;
  terrainMeta: TerrainMetaMap;
  onOpenTerrains: () => void;
  onViewTerrain: (slot: number, assetId: string, version: number) => void;
  confirm: (request: ConfirmRequest) => void;
  setStatus: (text: string, kind?: 'ok' | 'error') => void;
}

export function TerrainsTab({
  map,
  mapVersion,
  terrainMeta,
  onOpenTerrains,
  onViewTerrain,
  confirm,
  setStatus,
}: Props) {
  const removeTerrain = useEditorStore((state) => state.removeTerrain);
  const refs = useMemo(
    () => [...(map?.terrain_refs ?? [])].sort((a, b) => a.slot - b.slot),
    [map, mapVersion],
  );
  const usage = useMemo(() => {
    const result: Record<number, { tiles: number; triggers: number }> = {};
    if (map) for (const ref of refs) result[ref.slot] = collectTerrainUsage(map, ref.slot);
    return result;
  }, [map, mapVersion, refs]);

  if (!map) return null;

  const remove = (slot: number): void => {
    const used = usage[slot] ?? { tiles: 0, triggers: 0 };
    confirm({
      title: `删除地形槽位 ${slot}`,
      body: `该槽位影响 ${used.tiles} 个地块（改回平原）和 ${used.triggers} 个触发器（地形参数改回平原）；删除后后续地形槽位整体 -1。`,
      confirmLabel: '删除地形',
      danger: true,
      onConfirm: () => {
        const removed = removeTerrain(slot);
        setStatus(
          removed ? `已删除地形 ${slot}：${removed.tiles} 个地块改为平原` : `已删除地形 ${slot}`,
          removed ? 'ok' : 'error',
        );
      },
    });
  };

  return (
    <div className="nle-tab-page">
      <div className="nle-tab-intro">
        <span>地图只引用地形素材的版本；贴图与规则在素材工作室里维护。</span>
      </div>

      {refs.length === 0 ? (
        <EmptyState
          icon={<Icon name="terrain" size={22} />}
          title="还没有引用地形"
          text="内置平原地形始终可用；导入自定义地形后会出现在画笔调色板。"
          action={
            <button type="button" className="btn sm" onClick={onOpenTerrains}>
              <Icon name="folder" size={12} />打开地形库
            </button>
          }
        />
      ) : (
        <div className="nle-terrain-list">
          {refs.map((ref) => {
            const meta = terrainMeta[ref.slot];
            const icon = meta?.previewUrl ?? meta?.iconUrl;
            const used = usage[ref.slot] ?? { tiles: 0, triggers: 0 };
            return (
              <div className="nle-terrain-card" key={ref.slot}>
                <div className="nle-terrain-thumb" title={meta?.name ?? '素材缺失'}>
                  {icon ? (
                    <img src={icon} alt="" draggable={false} />
                  ) : (
                    <span className="nle-terrain-missing">
                      <Icon name="warn" size={14} />
                    </span>
                  )}
                  <span className="nle-terrain-slot mono">{ref.slot}</span>
                </div>
                <div className="nle-terrain-info">
                  <b title={meta?.name ?? '素材缺失'}>{meta?.name ?? '素材缺失'}</b>
                  <span className="nle-terrain-sub">
                    {meta?.author ?? '未知作者'} · v{ref.version}
                    {meta && !meta.published ? ' · 未发布' : ''}
                  </span>
                  <span className="nle-terrain-usage mono">
                    地块 {used.tiles} · 触发器 {used.triggers}
                  </span>
                </div>
                <div className="nle-terrain-actions">
                  <button
                    type="button"
                    className="icon-btn"
                    title="只读查看该地形版本"
                    aria-label="查看地形"
                    onClick={() => onViewTerrain(ref.slot, ref.asset_id, ref.version)}
                  >
                    <Icon name="eye" size={14} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn nle-danger-hover"
                    title="移除地形引用"
                    aria-label="移除地形"
                    onClick={() => remove(ref.slot)}
                  >
                    <Icon name="trash" size={14} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {refs.length > 0 ? (
        <button type="button" className="btn nle-wide-btn" onClick={onOpenTerrains}>
          <Icon name="plus" size={13} />导入地形
        </button>
      ) : null}
      <p className="field-hint">
        槽位从 64 起连续编号；删除会重排后续槽位，并同步改写棋盘与触发器里的地形参数。
      </p>
    </div>
  );
}
