// 社区宏目录：我的/订阅分组、版本展示、去重。
import type { AssetMeta, ComponentFamily, MacroKind } from '@dl/shared';

export interface MacroCatalogEntry {
  assetId: string;
  name: string;
  label: string;
  family: ComponentFamily;
  /** 组件宏 / 片段 / 触发器组合 */
  kind?: MacroKind;
  macroId: string;
  version: number;
  group: 'mine' | 'subscribed';
}

export function macroEntryKey(assetId: string, version: number): string {
  return `${assetId}@${version}`;
}

function entryOf(asset: AssetMeta, version: number, group: 'mine' | 'subscribed'): MacroCatalogEntry | null {
  if (!asset.macroFamily || !asset.macroId) return null;
  if (!Number.isFinite(version) || version <= 0) return null;
  return {
    assetId: asset.id,
    name: asset.name,
    label: asset.macroLabel ?? asset.name,
    family: asset.macroFamily,
    ...(asset.macroKind ? { kind: asset.macroKind } : {}),
    macroId: asset.macroId,
    version,
    group,
  };
}

/**
 * 我的用当前版本；订阅用钉住版本；相同 id@version 去重，我的优先。
 * 仅保留后端已填充宏元数据的 trigger_combo。
 */
export function buildMacroCatalog(
  mine: readonly AssetMeta[],
  subscribed: readonly AssetMeta[],
): MacroCatalogEntry[] {
  const out: MacroCatalogEntry[] = [];
  const seen = new Set<string>();
  for (const asset of mine) {
    const entry = entryOf(asset, asset.version, 'mine');
    if (!entry) continue;
    const key = macroEntryKey(entry.macroId, entry.version);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
  }
  for (const asset of subscribed) {
    const entry = entryOf(asset, asset.subscribedVersion ?? asset.version, 'subscribed');
    if (!entry) continue;
    const key = macroEntryKey(entry.macroId, entry.version);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
  }
  return out;
}

export function splitCatalog(entries: readonly MacroCatalogEntry[]): {
  mine: MacroCatalogEntry[];
  subscribed: MacroCatalogEntry[];
} {
  return {
    mine: entries.filter((entry) => entry.group === 'mine'),
    subscribed: entries.filter((entry) => entry.group === 'subscribed'),
  };
}

export function catalogLabel(entry: MacroCatalogEntry): string {
  return `${entry.label} (v${entry.version})`;
}
