// 导入组合宏：列出我的 / 订阅的触发器宏，选择版本与实例 id 后插入地图。
import { useEffect, useMemo, useState } from 'react';
import type { AssetMeta, TriggerMacroDef } from '@dl/shared';
import { isTriggerMacroLogic } from '@dl/shared';
import { getAssetVersion, listAssets } from '../../api/assets';
import { formatDisplay } from '../trigger/registry/display';
import { useMapTriggerSession } from '../trigger/editor/state/map-session';
import { Icon } from '../trigger/macro-editor/Icon';
import { Modal } from './ui';

interface ComboEntry {
  asset: AssetMeta;
  macro: TriggerMacroDef;
  description: string;
  group: 'mine' | 'subscribed';
}

export function ComboImportDialog({
  folderId,
  onClose,
}: {
  folderId: string | null;
  onClose: () => void;
}) {
  const importCombo = useMapTriggerSession((state) => state.importCombo);
  const [entries, setEntries] = useState<ComboEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [id, setId] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    Promise.all([
      listAssets({ scope: 'mine', kind: 'trigger_combo', pageSize: 60 }),
      listAssets({ scope: 'subscribed', kind: 'trigger_combo', pageSize: 60 }),
    ])
      .then(async ([mine, subscribed]) => {
        const rows: Array<{ asset: AssetMeta; group: 'mine' | 'subscribed' }> = [
          ...mine.assetList.map((asset) => ({ asset, group: 'mine' as const })),
          ...subscribed.assetList.map((asset) => ({ asset, group: 'subscribed' as const })),
        ].filter((row) => row.asset.macroKind === 'trigger');
        const loaded = await Promise.all(
          rows.map(async (row) => {
            const version = row.group === 'subscribed' ? row.asset.subscribedVersion ?? row.asset.version : row.asset.version;
            try {
              const detail = await getAssetVersion(row.asset.id, version);
              if (!isTriggerMacroLogic(detail.logic)) return null;
              const macro = detail.logic.macro;
              if (macro.kind !== 'trigger') return null;
              return {
                asset: { ...row.asset, version },
                macro,
                description: detail.logic.description ?? '',
                group: row.group,
              } satisfies ComboEntry;
            } catch {
              return null;
            }
          }),
        );
        if (cancelled) return;
        const valid = loaded.filter((entry): entry is ComboEntry => entry !== null);
        setEntries(valid);
        if (valid[0]) {
          setSelected(`${valid[0].asset.id}@${valid[0].asset.version}`);
          setId(defaultInstanceId(valid[0]));
        }
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(reason instanceof Error ? reason.message : String(reason));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const current = useMemo(
    () => entries.find((entry) => `${entry.asset.id}@${entry.asset.version}` === selected) ?? null,
    [entries, selected],
  );

  const pick = (entry: ComboEntry): void => {
    setSelected(`${entry.asset.id}@${entry.asset.version}`);
    setId(defaultInstanceId(entry));
  };

  const confirm = (): void => {
    if (!current || !id.trim()) return;
    setBusy(true);
    const ok = importCombo({
      id,
      macro: current.macro,
      folderId,
      dependencies: current.macro.dependencies ?? [],
    });
    setBusy(false);
    if (ok) onClose();
  };

  return (
    <Modal
      title="导入组合宏"
      onClose={onClose}
      size="lg"
      footer={
        <>
          <button type="button" className="btn sm" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="btn sm primary"
            disabled={!current || !id.trim() || busy}
            onClick={confirm}
          >
            导入并编辑
          </button>
        </>
      }
    >
      <div className="nle-combo-import">
        {loading ? (
          <p className="nle-combo-empty">加载中…</p>
        ) : error ? (
          <p className="nle-combo-empty tge-error">{error}</p>
        ) : entries.length === 0 ? (
          <p className="nle-combo-empty">
            没有可用的触发器组合宏。先在「素材库 → 触发器宏」里创建并发布一个组合。
          </p>
        ) : (
          <div className="nle-combo-list">
            {entries.map((entry) => {
              const key = `${entry.asset.id}@${entry.asset.version}`;
              return (
                <button
                  key={key}
                  type="button"
                  className={`nle-combo-item${selected === key ? ' is-selected' : ''}`}
                  onClick={() => pick(entry)}
                >
                  <span className="nle-combo-name">
                    <Icon name="effect" size={13} />
                    {entry.macro.display.label}
                    <span className="mono nle-combo-ver">v{entry.asset.version}</span>
                    {entry.group === 'subscribed' && <span className="nle-badge">订阅</span>}
                  </span>
                  <span className="nle-combo-desc">{comboPreview(entry.macro)}</span>
                </button>
              );
            })}
          </div>
        )}

        {current && (
          <div className="nle-combo-confirm">
            {current.description && <p className="nle-combo-desc">{current.description}</p>}
            <label className="nle-combo-id">
              实例 id
              <input
                className="inp mono"
                value={id}
                maxLength={64}
                onChange={(event) => setId(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') confirm();
                }}
              />
            </label>
            <p className="nle-combo-hint">
              组合内部的触发器 / 文本 / 变量会自动加上「{id || '实例 id'}/」前缀，可多次导入互不冲突。
            </p>
          </div>
        )}
      </div>
    </Modal>
  );
}

function defaultInstanceId(entry: ComboEntry): string {
  const slug = entry.macro.id.replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 40) || 'combo';
  return `combo_${slug}`;
}

function comboPreview(macro: TriggerMacroDef): string {
  const when = formatDisplay(
    { label: macro.display.label, template: macro.display.when },
    {
      param: (key) => `[${key}]`,
      list: (key) => `[${key}]`,
      patch: () => '…',
      slot: (name) => `[${name}]`,
    },
  );
  const then = formatDisplay(
    { label: macro.display.label, template: macro.display.then },
    {
      param: (key) => `[${key}]`,
      list: (key) => `[${key}]`,
      patch: () => '…',
      slot: (name) => `[${name}]`,
    },
  );
  return `当 ${when} 则 ${then}`;
}
