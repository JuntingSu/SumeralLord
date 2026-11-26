// profile：三宿主的 family 范围、op 过滤、区域显示与校验入口。
import { describe, expect, it } from 'vitest';
import type { MapView } from '@dl/shared';
import { createMacroProfile, createMapProfile, createTerrainProfile } from '../../src/editor/trigger/editor/model/profile';
import type { MacroMeta } from '../../src/editor/trigger/editor/model/types';
import { emptyDoc } from '../../src/editor/trigger/editor/model/types';

function stubMapView(): MapView {
  const empty = () => [];
  return {
    seats: empty,
    teams: empty,
    flags: empty,
    terrains: empty,
    tiles: empty,
    triggers: empty,
    texts: empty,
    vars: empty,
    valueCids: empty,
    paths: empty,
    containsTile: () => false,
  } as unknown as MapView;
}

const pickers = {
  pickTile: async () => null,
  pickRelativeTile: async () => null,
  pickSeatOrder: async () => null,
  pickPosition: async () => null,
  pickTextId: async () => null,
  pickVarId: async () => null,
  pickTriggerId: async () => null,
  pickValue: async () => null,
};

const mapProfile = createMapProfile({
  pickers,
  mapView: stubMapView(),
  triggerIds: ['t1'],
  textIds: [],
  varIds: [],
  macros: [],
});

const terrainProfile = createTerrainProfile({ pickers });

const macroMeta: MacroMeta = {
  id: 'm1',
  version: 1,
  schemaVersion: 1,
  kind: 'component',
  family: 'condition',
  slots: [],
  display: { label: '宏', template: [] },
};
const macroProfile = createMacroProfile(macroMeta, pickers);

describe('profile', () => {
  it('地图 profile 开放三 family 与 map op', () => {
    expect(mapProfile.families).toEqual(['condition', 'effect', 'value']);
    expect(mapProfile.showConditionArea).toBe(true);
    expect(mapProfile.showEffectArea).toBe(true);
    expect(mapProfile.isOpAllowed('effect', 'set_terrain')).toBe(true);
    expect(mapProfile.allowMacros).toBe(true);
    expect(mapProfile.allowHole).toBe(false);
  });

  it('地形 profile 只开放 terrain op 且禁用宏', () => {
    expect(terrainProfile.isOpAllowed('effect', 'spawn_soldier')).toBe(true);
    expect(terrainProfile.isOpAllowed('effect', 'set_terrain')).toBe(false);
    expect(terrainProfile.isOpAllowed('condition', 'soldier_enter')).toBe(true);
    expect(terrainProfile.allowMacros).toBe(false);
  });

  it('宏 profile 按 family 只显示一个主体区', () => {
    expect(macroProfile.families).toEqual(['condition']);
    expect(macroProfile.showConditionArea).toBe(true);
    expect(macroProfile.showEffectArea).toBe(false);
    expect(macroProfile.showValueBody).toBe(false);
    expect(macroProfile.allowHole).toBe(true);
    expect(macroProfile.allowSlotRef).toBe(true);
    // 组合宏允许在 body 内调用组件宏（触发器组合特性）
    expect(macroProfile.allowMacros).toBe(true);
  });

  it('空条件在地图校验里产生 global error', () => {
    const doc = emptyDoc();
    const issues = mapProfile.validate(doc, { id: 't1', priority: 0, once: false, repeatable: false });
    expect(issues.some((issue) => issue.severity === 'error' && issue.global)).toBe(true);
  });
});
