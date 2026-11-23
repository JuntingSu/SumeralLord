// 社区宏数据源：我的/订阅资产 → 目录；按 pin 版本加载宏定义。
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { MacroDef } from '@dl/shared';
import { isTriggerMacroLogic, validateMacroDef } from '@dl/shared';
import { getAssetVersion, listAssets } from '../../../../api/assets';
import { buildMacroCatalog, splitCatalog, type MacroCatalogEntry } from '../model/macro-catalog';

export interface MacroCatalogState {
  mine: MacroCatalogEntry[];
  subscribed: MacroCatalogEntry[];
  loading: boolean;
  error: string;
  reload(): void;
}

export function useMacroCatalog(enabled: boolean): MacroCatalogState {
  const [mine, setMine] = useState<MacroCatalogEntry[]>([]);
  const [subscribed, setSubscribed] = useState<MacroCatalogEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const reload = useCallback(() => setReloadKey((key) => key + 1), []);

  useEffect(() => {
    if (!enabled) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError('');
    Promise.all([
      listAssets({ scope: 'mine', kind: 'trigger_combo', pageSize: 60 }),
      listAssets({ scope: 'subscribed', kind: 'trigger_combo', pageSize: 60 }),
    ])
      .then(([mineResult, subscribedResult]) => {
        if (cancelled) return;
        const entries = buildMacroCatalog(mineResult.assetList, subscribedResult.assetList);
        const grouped = splitCatalog(entries);
        setMine(grouped.mine);
        setSubscribed(grouped.subscribed);
      })
      .catch((reason: unknown) => {
        if (cancelled) return;
        setMine([]);
        setSubscribed([]);
        setError(reason instanceof Error ? reason.message : String(reason));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, reloadKey]);

  return useMemo(
    () => ({ mine, subscribed, loading, error, reload }),
    [mine, subscribed, loading, error, reload],
  );
}

/** 导入订阅/自己的宏：按 pin 版本取资产，校验 v2 宏逻辑。 */
export async function importMacroAsset(assetId: string, version: number): Promise<MacroDef> {
  const detail = await getAssetVersion(assetId, version);
  const logic = detail.logic;
  if (!isTriggerMacroLogic(logic)) {
    throw new Error('该素材不是触发器宏（v2）');
  }
  const issues = validateMacroDef(logic.macro);
  const firstError = issues.find((issue) => issue.severity === 'error');
  if (firstError) throw new Error(firstError.message);
  return logic.macro;
}
