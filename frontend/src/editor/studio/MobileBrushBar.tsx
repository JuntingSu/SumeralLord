// 移动端底部画笔栏：地形 / 归属 / 兵力 + 合成预览。
import { useState } from 'react';
import type { MapFileData } from '@dl/shared';
import {
  NO_SOLDIER_TERRAIN,
  OWNER_COLORS,
  OWNER_LABELS,
  OWNER_ORDER,
  TERRAIN,
  TILE_OWNER,
  flagColor,
  flagImageOwner,
} from '../core/constants';
import { terrainColor, terrainLabel, terrainOrder, terrainTextureUrl } from '../core/terrain-display';
import type { TerrainMetaMap } from '../core/terrain-display';
import { TERRAIN_NONE, type BrushState } from '../core/brush';
import { Icon } from '../trigger/macro-editor/Icon';

function ownerFlagNum(map: MapFileData | null, owner: number): number {
  if (owner >= 1 && owner <= 127) return map?.player_list.find((player) => player.seat === owner)?.flag ?? 8;
  return owner;
}

function ownerLabel(map: MapFileData | null, owner: number): string {
  if (owner >= 1 && owner <= 127) {
    const seat = map?.player_list.find((player) => player.seat === owner);
    return seat ? `P${seat.seat} ${seat.name}` : `P${owner}`;
  }
  return OWNER_LABELS[owner] ?? String(owner);
}

export function MobileBrushBar({
  map,
  brush,
  terrainMeta,
  onBrush,
  onOpenTerrains,
}: {
  map: MapFileData | null;
  brush: BrushState;
  terrainMeta: TerrainMetaMap;
  onBrush: (patch: Partial<BrushState>) => void;
  onOpenTerrains: () => void;
}) {
  const [open, setOpen] = useState<'terrain' | 'owner' | 'strength' | null>(null);
  const terrains = terrainOrder(map);
  const owners = [...OWNER_ORDER, ...(map?.player_list ?? []).map((player) => player.seat)];
  const flagUrl = flagImageOwner(ownerFlagNum(map, brush.owner));
  const showTerrain = brush.terrain >= 0;
  const texture = showTerrain ? terrainTextureUrl(brush.terrain, terrainMeta) : null;
  const noSoldierTile = showTerrain && NO_SOLDIER_TERRAIN.has(brush.terrain);
  const effectiveStrength =
    brush.owner === TILE_OWNER.EMPTY || noSoldierTile ? 0 : brush.strength;

  const chip = (key: 'terrain' | 'owner' | 'strength', caption: string, current: string) => (
    <button
      type="button"
      className={`nle-mb-chip${open === key ? ' is-open' : ''}`}
      onClick={() => setOpen(open === key ? null : key)}
    >
      <span>{caption}</span>
      <b>{current}</b>
    </button>
  );

  return (
    <div className="nle-mobile-brush">
      <div className="nle-mb-preview">
        <span
          className={`nle-mb-hex${showTerrain ? '' : ' is-bare'}`}
          style={
            showTerrain
              ? {
                  backgroundColor: terrainColor(brush.terrain, terrainMeta),
                  backgroundImage: texture ? `url('${texture}')` : undefined,
                }
              : undefined
          }
        >
          {effectiveStrength > 0 ? (
            <>
              <span
                className="nle-mb-flag"
                style={{
                  backgroundImage: flagUrl ? `url('${flagUrl}')` : undefined,
                  backgroundColor: flagUrl ? undefined : flagColor(ownerFlagNum(map, brush.owner)),
                }}
              />
              <span className="nle-mb-num">{effectiveStrength}</span>
            </>
          ) : null}
        </span>
      </div>

      {chip('terrain', '地形', showTerrain ? terrainLabel(brush.terrain, terrainMeta) : '不选择')}
      {chip('owner', '归属', brush.owner >= 1 && brush.owner <= 127 ? `P${brush.owner}` : OWNER_LABELS[brush.owner])}
      {chip('strength', '兵力', String(brush.strength))}

      {open ? <div className="nle-mb-scrim" onClick={() => setOpen(null)} aria-hidden="true" /> : null}

      {open === 'terrain' ? (
        <div className="nle-mb-pop nle-mb-pop-grid">
          <button
            type="button"
            className={`nle-mb-terrain${brush.terrain < 0 ? ' on' : ''}`}
            onClick={() => {
              onBrush({ terrain: TERRAIN_NONE });
              setOpen(null);
            }}
          >
            <span className="is-none">
              <Icon name="minus" size={14} />
            </span>
            不选择
          </button>
          {terrains.map((terrain) => {
            const meta = terrainMeta[terrain];
            const missing = terrain >= 64 && !meta;
            const url = missing ? null : terrainTextureUrl(terrain, terrainMeta);
            return (
              <button
                key={terrain}
                type="button"
                className={`nle-mb-terrain${brush.terrain === terrain ? ' on' : ''}`}
                onClick={() => {
                  onBrush({ terrain });
                  setOpen(null);
                }}
              >
                <span
                  className={url ? undefined : 'is-flat'}
                  style={{
                    backgroundColor: url || missing ? undefined : terrainColor(terrain, terrainMeta),
                    backgroundImage: url ? `url('${url}')` : undefined,
                  }}
                />
                {missing ? '缺失' : terrainLabel(terrain, terrainMeta)}
              </button>
            );
          })}
          <button
            type="button"
            className="nle-mb-terrain nle-mb-terrain-add"
            onClick={() => {
              setOpen(null);
              onOpenTerrains();
            }}
          >
            <Icon name="plus" size={14} />
            导入
          </button>
        </div>
      ) : null}

      {open === 'owner' ? (
        <div className="nle-mb-pop">
          {owners.map((owner) => {
            const flag = ownerFlagNum(map, owner);
            const url = flagImageOwner(flag);
            return (
              <button
                key={owner}
                type="button"
                className={brush.owner === owner ? 'on' : ''}
                onClick={() => {
                  onBrush({ owner });
                  setOpen(null);
                }}
              >
                <span
                  className="nle-swatch"
                  style={
                    url
                      ? { backgroundImage: `url('${url}')` }
                      : { backgroundColor: owner === 128 ? OWNER_COLORS[128] : flagColor(flag) }
                  }
                />
                {ownerLabel(map, owner)}
                {brush.owner === owner ? <Icon name="check" size={13} /> : null}
              </button>
            );
          })}
        </div>
      ) : null}

      {open === 'strength' ? (
        <div className="nle-mb-pop nle-mb-strength">
          <input
            className="inp mono"
            type="number"
            min={0}
            max={255}
            value={brush.strength}
            onChange={(event) =>
              onBrush({ strength: Math.max(0, Math.min(255, Math.round(Number(event.target.value) || 0))) })
            }
          />
          <input
            className="nle-range"
            type="range"
            min={0}
            max={255}
            value={brush.strength}
            onChange={(event) => onBrush({ strength: Number(event.target.value) })}
          />
          <button type="button" className="btn sm primary" onClick={() => setOpen(null)}>
            确定
          </button>
        </div>
      ) : null}

      {brush.terrain === TERRAIN.VOID ? <span className="nle-mb-note">虚空不可进入</span> : null}
    </div>
  );
}
