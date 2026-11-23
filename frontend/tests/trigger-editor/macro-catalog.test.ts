// 社区宏目录：我的/订阅、pin 版本、名称(vN)、去重。
import { describe, expect, it } from 'vitest';
import type { AssetMeta } from '@dl/shared';
import {
  buildMacroCatalog,
  catalogLabel,
  macroEntryKey,
  splitCatalog,
} from '../../src/editor/trigger/editor/model/macro-catalog';

function meta(partial: Partial<AssetMeta> & { id: string }): AssetMeta {
  return {
    kind: 'trigger_combo',
    ownerId: 1,
    name: '宏',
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
    ...partial,
  };
}

describe('buildMacroCatalog', () => {
  it('我的用当前版本，订阅用钉住版本', () => {
    const mine = meta({ id: 'a1', version: 3, macroFamily: 'effect', macroId: 'm1', macroLabel: '生成兵' });
    const subscribed = meta({
      id: 'a2',
      version: 9,
      subscribed: true,
      subscribedVersion: 2,
      macroFamily: 'condition',
      macroId: 'm2',
      macroLabel: '满足',
    });
    const entries = buildMacroCatalog([mine], [subscribed]);
    expect(entries).toEqual([
      {
        assetId: 'a1',
        name: '宏',
        label: '生成兵',
        family: 'effect',
        macroId: 'm1',
        version: 3,
        group: 'mine',
      },
      {
        assetId: 'a2',
        name: '宏',
        label: '满足',
        family: 'condition',
        macroId: 'm2',
        version: 2,
        group: 'subscribed',
      },
    ]);
    expect(entries.map(catalogLabel)).toEqual(['生成兵 (v3)', '满足 (v2)']);
  });

  it('过滤非宏与非法版本', () => {
    const plain = meta({ id: 'a1', version: 2 });
    const badVersion = meta({ id: 'a2', version: 0, macroFamily: 'effect', macroId: 'm2' });
    expect(buildMacroCatalog([plain, badVersion], [])).toEqual([]);
  });

  it('相同 id@version 去重，我的优先', () => {
    const mine = meta({ id: 'a1', version: 2, macroFamily: 'effect', macroId: 'm', macroLabel: '我的' });
    const subscribed = meta({
      id: 'a1',
      version: 2,
      subscribedVersion: 2,
      subscribed: true,
      macroFamily: 'effect',
      macroId: 'm',
      macroLabel: '订阅',
    });
    const entries = buildMacroCatalog([mine], [subscribed]);
    expect(entries).toHaveLength(1);
    expect(entries[0].group).toBe('mine');
    expect(entries[0].label).toBe('我的');
  });

  it('分组与 key', () => {
    const mine = meta({ id: 'a1', version: 1, macroFamily: 'effect', macroId: 'm1' });
    const sub = meta({ id: 'a2', version: 1, subscribedVersion: 1, macroFamily: 'effect', macroId: 'm2' });
    const grouped = splitCatalog(buildMacroCatalog([mine], [sub]));
    expect(grouped.mine).toHaveLength(1);
    expect(grouped.subscribed).toHaveLength(1);
    expect(macroEntryKey('a2', 1)).toBe('a2@1');
  });
});
