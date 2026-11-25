// 左栏：画笔（预览 / 地形 / 归属 / 兵力）。地形可“不选择”，归属用带旗帜预览的下拉栏。
import { useEffect, useState } from 'react';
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
import {
  terrainColor,
  terrainLabel,
  terrainOrder,
  terrainTextureUrl,
} from '../core/terrain-display';
import { TERRAIN_NONE, type BrushState } from '../core/brush';
import type { TerrainMetaMap } from '../core/terrain-display';
import { Icon } from '../trigger/macro-editor/Icon';
import { useOutside } from './ui';

interface Props {
  map: MapFileData | null;
  brush: BrushState;
  terrainMeta: TerrainMetaMap;
  onBrush: (patch: Partial<BrushState>) => void;
  onOpenTerrains: () => void;
}

function ownerFlagNum(map: MapFileData | null, owner: number): number {
  if (owner >= 1 && owner <= 127) {
    return map?.player_list.find((player) => player.seat === owner)?.flag ?? 8;
  }
  return owner;
}

function ownerLabel(map: MapFileData | null, owner: number): string {
  if (owner >= 1 && owner <= 127) {
    const seat = map?.player_list.find((player) => player.seat === owner);
    return seat ? `P${seat.seat} ${seat.name}` : `P${owner}`;
  }
  return OWNER_LABELS[owner] ?? String(owner);
}

const OWNER_SUB: Record<number, string> = {
  [TILE_OWNER.EMPTY]: '清空归属与兵力',
  [TILE_OWNER.WILD]: '中立势力',
  [TILE_OWNER.BLOCKER]: '阻挡中立',
};

function Swatch({ map, owner }: { map: MapFileData | null; owner: number }) {
  const flag = ownerFlagNum(map, owner);
  const url = flagImageOwner(flag);
  return (
    <span
      className="nle-swatch"
      style={
        url
          ? { backgroundImage: `url('${url}')` }
          : { backgroundColor: owner === 128 ? OWNER_COLORS[128] ?? '#9e9e9e' : flagColor(flag) }
      }
    />
  );
}

export function BrushPanel({ map, brush, terrainMeta, onBrush, onOpenTerrains }: Props) {
  const [ownerOpen, setOwnerOpen] = useState(false);
  const [ownerMenu, setOwnerMenu] = useState<{ left: number; top: number; width: number } | null>(null);
  const ownerWrapRef = useOutside<HTMLDivElement>(() => setOwnerOpen(false), ownerOpen);

  useEffect(() => {
    if (!ownerOpen) return;
    const close = (event: Event): void => {
      const target = event.target as Node | null;
      // 菜单自身滚动不关闭；左侧栏滚动时关闭，避免固定菜单错位
      if (target && ownerWrapRef.current?.contains(target)) return;
      setOwnerOpen(false);
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      setOwnerOpen(false);
    };
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [ownerOpen, ownerWrapRef]);

  // 地图是可变对象，势力/地形引用会在原对象上增删；这里每次渲染重算，避免 memo 饥饿
  const terrains = terrainOrder(map);
  const playerOwners = [...(map?.player_list ?? [])].sort((a, b) => a.seat - b.seat);
  const owners = [...OWNER_ORDER, ...playerOwners.map((player) => player.seat)];
  const showTerrain = brush.terrain >= 0;
  const noSoldierTile = showTerrain && NO_SOLDIER_TERRAIN.has(brush.terrain);
  const effectiveStrength =
    brush.owner === TILE_OWNER.EMPTY || noSoldierTile ? 0 : brush.strength;
  const showSoldier = effectiveStrength > 0;
  const selectedTerrain = showTerrain ? terrainLabel(brush.terrain, terrainMeta) : '不选择';
  const ruleText = !showTerrain
    ? '不改地形，只写归属与兵力'
    : brush.owner === TILE_OWNER.EMPTY
      ? '无主格 → 兵力强制 0'
      : noSoldierTile
        ? '山地 / 虚空 → 不留兵'
        : '地形 + 归属 + 兵力';

  const openOwnerMenu = (): void => {
    if (ownerOpen) {
      setOwnerOpen(false);
      return;
    }
    const rect = ownerWrapRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = Math.max(rect.width, 216);
    const menuHeight = Math.min(288, owners.length * 38 + 14);
    const below = window.innerHeight - rect.bottom;
    const top = below < menuHeight + 14 ? Math.max(8, rect.top - menuHeight - 6) : rect.bottom + 6;
    setOwnerMenu({
      left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)),
      top,
      width,
    });
    setOwnerOpen(true);
  };

  return (
    <div className="nle-brush">
      <div className="panel-head">
        <span className="panel-title">
          <span className="cn">画笔</span>
        </span>
        <span className="panel-count">{terrains.length} 槽</span>
      </div>

      <div className="panel-scroll">
        <div className="nle-brush-card">
          <div
            className={`nle-brush-hex${showTerrain ? '' : ' is-bare'}`}
            style={
              showTerrain
                ? {
                    backgroundColor: terrainColor(brush.terrain, terrainMeta),
                    backgroundImage: (() => {
                      const url = terrainTextureUrl(brush.terrain, terrainMeta);
                      return url ? `url('${url}')` : undefined;
                    })(),
                  }
                : undefined
            }
          >
            {showTerrain && brush.terrain === TERRAIN.CITY ? <span className="nle-brush-ring" /> : null}
            {showSoldier ? (
              <>
                <span
                  className="nle-brush-flag"
                  style={{
                    backgroundImage: (() => {
                      const url = flagImageOwner(ownerFlagNum(map, brush.owner));
                      return url ? `url('${url}')` : undefined;
                    })(),
                    backgroundColor: flagImageOwner(ownerFlagNum(map, brush.owner))
                      ? undefined
                      : flagColor(ownerFlagNum(map, brush.owner)),
                  }}
                />
                <span className="nle-brush-num">{effectiveStrength}</span>
              </>
            ) : null}
          </div>
          <div className="nle-brush-meta">
            <b>{selectedTerrain}</b>
            <span>{ownerLabel(map, brush.owner)}</span>
            <span className="nle-brush-rule">{ruleText}</span>
          </div>
        </div>

        <section className="nle-sec">
          <div className="nle-sec-head">
            <span className="cn">地形</span>
            <span className="line" />
            <span className="panel-count">{terrains.length}</span>
          </div>
          <div className="nle-terrain-grid">
            <button
              type="button"
              className={`nle-terrain-tile${brush.terrain < 0 ? ' on' : ''}`}
              title="不选择地形：只改写归属与兵力"
              onClick={() => onBrush({ terrain: TERRAIN_NONE })}
            >
              <span className="nle-terrain-art is-none">
                <Icon name="minus" size={16} />
              </span>
              <span className="nle-terrain-name">不选择</span>
            </button>
            {terrains.map((terrain) => {
              const custom = terrain >= 64;
              const meta = terrainMeta[terrain];
              const missing = custom && !meta;
              const url = missing ? null : terrainTextureUrl(terrain, terrainMeta);
              return (
                <button
                  key={terrain}
                  type="button"
                  className={`nle-terrain-tile${brush.terrain === terrain ? ' on' : ''}${missing ? ' missing' : ''}`}
                  title={`${terrainLabel(terrain, terrainMeta)}${custom ? ` · 槽位 ${terrain}` : ''}`}
                  onClick={() => onBrush({ terrain })}
                >
                  <span
                    className={`nle-terrain-art${url ? '' : ' is-flat'}`}
                    style={{
                      backgroundColor: url || missing ? undefined : terrainColor(terrain, terrainMeta),
                      backgroundImage: url ? `url('${url}')` : undefined,
                    }}
                  >
                    {missing ? <Icon name="warn" size={12} /> : null}
                  </span>
                  <span className="nle-terrain-name">{missing ? '素材缺失' : terrainLabel(terrain, terrainMeta)}</span>
                  {custom ? <span className="nle-terrain-slot mono">{terrain}</span> : null}
                </button>
              );
            })}
          </div>
          <button type="button" className="nle-link-btn" onClick={onOpenTerrains}>
            <Icon name="folder" size={12} />从地形库导入
          </button>
        </section>

        <section className="nle-sec">
          <div className="nle-sec-head">
            <span className="cn">归属</span>
            <span className="line" />
          </div>
          <div className="nle-owner-field" ref={ownerWrapRef}>
            <Swatch map={map} owner={brush.owner} />
            <button
              type="button"
              className="nle-owner-trigger"
              aria-haspopup="listbox"
              aria-expanded={ownerOpen}
              aria-label="选择地块归属"
              onClick={openOwnerMenu}
            >
              <span>{ownerLabel(map, brush.owner)}</span>
              <Icon name="chev" size={12} />
            </button>
            {ownerOpen && ownerMenu ? (
              <div
                className="nle-owner-menu"
                role="listbox"
                style={{ left: ownerMenu.left, top: ownerMenu.top, width: ownerMenu.width }}
              >
                {owners.map((owner) => {
                  const seat = owner >= 1 && owner <= 127 ? owner : null;
                  return (
                    <button
                      key={owner}
                      type="button"
                      role="option"
                      aria-selected={brush.owner === owner}
                      className={`nle-owner-option${brush.owner === owner ? ' on' : ''}`}
                      onClick={() => {
                        onBrush({ owner });
                        setOwnerOpen(false);
                      }}
                    >
                      <Swatch map={map} owner={owner} />
                      <span className="nle-owner-option-main">
                        <b>{ownerLabel(map, owner)}</b>
                        {seat ? <em className="mono">seat {seat}</em> : <em>{OWNER_SUB[owner] ?? '中立'}</em>}
                      </span>
                      {brush.owner === owner ? <Icon name="check" size={13} /> : null}
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
          <p className="field-hint">无主会同时清空兵力；野生 / 阻挡可驻中立兵。</p>
        </section>

        <section className="nle-sec">
          <div className="nle-sec-head">
            <span className="cn">兵力</span>
            <span className="line" />
            <span className="panel-count">0–255</span>
          </div>
          <div className="nle-stepper">
            <button
              type="button"
              className="icon-btn"
              aria-label="减少兵力"
              onClick={() => onBrush({ strength: Math.max(0, brush.strength - 1) })}
            >
              <Icon name="minus" size={14} />
            </button>
            <input
              className="inp mono nle-stepper-input"
              type="number"
              min={0}
              max={255}
              value={brush.strength}
              onChange={(event) =>
                onBrush({ strength: Math.max(0, Math.min(255, Math.round(Number(event.target.value) || 0))) })
              }
            />
            <button
              type="button"
              className="icon-btn"
              aria-label="增加兵力"
              onClick={() => onBrush({ strength: Math.min(255, brush.strength + 1) })}
            >
              <Icon name="plus" size={14} />
            </button>
          </div>
          <input
            className="nle-range"
            type="range"
            min={0}
            max={255}
            value={brush.strength}
            onChange={(event) => onBrush({ strength: Number(event.target.value) })}
          />
          <div className="nle-presets">
            {[0, 1, 5, 10, 25].map((value) => (
              <button
                key={value}
                type="button"
                className={brush.strength === value ? 'on' : ''}
                onClick={() => onBrush({ strength: value })}
              >
                {value}
              </button>
            ))}
          </div>
        </section>

        <p className="nle-note">
          山地 / 虚空不可驻兵；无主格兵力强制为 0；野生 / 阻挡可驻兵。拖动模式下单击地块也会落笔。
        </p>
      </div>
    </div>
  );
}
