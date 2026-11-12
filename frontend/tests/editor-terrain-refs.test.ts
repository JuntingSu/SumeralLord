import { beforeEach, describe, expect, it } from 'vitest';
import type { AssetMeta } from '@dl/shared';
import { createDefaultMap } from '../src/editor/core/map';
import { useEditorStore } from '../src/editor/store/editorStore';

function asset(id: string, name: string): AssetMeta {
  return {
    id,
    kind: 'terrain',
    ownerId: 1,
    name,
    author: 'a',
    tags: [],
    version: 1,
    published: true,
    hasPublished: true,
    latestPublishedVersion: 1,
    referenceCount: 0,
    subscribed: false,
    subscribedVersion: null,
    hasNewerVersion: false,
    iconUrl: null,
    previewUrl: null,
    updatedAt: 0,
  };
}

const meta = (id: string, name: string): AssetMeta => asset(id, name);

describe('地图编辑器地形引用', () => {
  beforeEach(() => {
    useEditorStore.setState({
      map: createDefaultMap(2, 2, 2),
      editorId: 'map_test',
      mapVersion: 0,
      undoStack: [],
      redoStack: [],
      terrainMeta: {},
    });
  });

  it('导入分配 64/65 槽位，重复素材不再导入', () => {
    const store = useEditorStore.getState();
    expect(store.addTerrain(meta('t_aaaaaaaa', '沼泽'))).toBe(true);
    expect(store.addTerrain(meta('t_bbbbbbbb', '雪原'))).toBe(true);
    expect(store.addTerrain(meta('t_aaaaaaaa', '沼泽'))).toBe(false);
    const refs = useEditorStore.getState().map?.terrain_refs;
    expect(refs?.map((r) => r.slot)).toEqual([64, 65]);
    expect(refs?.map((r) => r.asset_id)).toEqual(['t_aaaaaaaa', 't_bbbbbbbb']);
  });

  it('删除后后续槽位 -1，棋盘与触发器数值同步', () => {
    const state = useEditorStore.getState();
    state.addTerrain(meta('t_aaaaaaaa', '沼泽'));
    state.addTerrain(meta('t_bbbbbbbb', '雪原'));
    state.addTerrain(meta('t_cccccccc', '熔岩'));
    const store = useEditorStore.getState();
    const map = store.map!;
    map.battlefield[0] = [64, 1, 1];
    map.battlefield[1] = [65, 1, 1];
    map.battlefield[2] = [66, 128, 0];
    map.trigger_schema_version = 4;
    map.triggers = [
      {
        id: 't1',
        when: {
          op: 'turn_start',
          params: { turn: { kind: 'literal', type: 'int', value: 1 } },
        },
        effects: [
          {
            op: 'set_terrain',
            params: {
              tile: { kind: 'literal', type: 'tile', value: 2 },
              terrain: { kind: 'literal', type: 'terrain', value: 66 },
            },
          },
        ],
      },
    ];

    const usage = store.removeTerrain(65);
    expect(usage).toEqual({ tiles: 1, triggers: 0 });
    const next = useEditorStore.getState();
    expect(next.map?.terrain_refs?.map((r) => r.slot)).toEqual([64, 65]);
    expect(next.map?.terrain_refs?.[1].asset_id).toBe('t_cccccccc');
    expect(next.map?.battlefield[1][0]).toBe(0);
    expect(next.map?.battlefield[2][0]).toBe(65);
    const effect = next.map?.triggers?.[0].effects[0];
    expect(effect && 'params' in effect ? effect.params.terrain : undefined).toEqual({
      kind: 'literal',
      type: 'terrain',
      value: 65,
    });
    expect(next.terrainMeta[64]?.name).toBe('沼泽');
    expect(next.terrainMeta[65]?.name).toBe('熔岩');
  });

  it('v4 组件树内的 patch / args / 值组件同步地形数值', () => {
    const state = useEditorStore.getState();
    state.addTerrain(meta('t_aaaaaaaa', '沼泽'));
    state.addTerrain(meta('t_bbbbbbbb', '雪原'));
    state.addTerrain(meta('t_cccccccc', '熔岩'));
    const store = useEditorStore.getState();
    const map = store.map!;
    map.battlefield[0] = [64, 1, 1];
    map.battlefield[1] = [65, 1, 1];
    map.battlefield[2] = [66, 128, 0];
    map.trigger_schema_version = 4;
    map.triggers = [
      {
        id: 't2',
        when: {
          op: 'state_assert',
          params: {
            path: { kind: 'literal', type: 'statePath', value: 'gamestate.tiles.{tile}.terrain' },
            args: { kind: 'args', fields: { tile: { kind: 'literal', type: 'tile', value: 2 } } },
            cmp: { kind: 'literal', value: '=' },
            value: { kind: 'literal', type: 'terrain', value: 66 },
          },
        },
        effects: [
          {
            op: 'set_terrain',
            params: {
              tile: { kind: 'literal', type: 'tile', value: 2 },
              terrain: {
                kind: 'value',
                node: {
                  op: 'state_value',
                  params: {
                    path: { kind: 'literal', type: 'statePath', value: 'gamestate.tiles.{tile}.terrain' },
                    args: { kind: 'args', fields: { tile: { kind: 'literal', type: 'tile', value: 2 } } },
                  },
                },
              },
            },
          },
        ],
      },
    ];

    expect(store.removeTerrain(65)).toEqual({ tiles: 1, triggers: 0 });
    const next = useEditorStore.getState();
    const trigger = next.map?.triggers?.[0];
    expect(trigger && 'params' in trigger.when ? trigger.when.params.value : undefined).toEqual({
      kind: 'literal',
      type: 'terrain',
      value: 65,
    });
    expect(next.map?.battlefield[2][0]).toBe(65);
  });
});
