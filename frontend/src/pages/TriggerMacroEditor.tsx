// P6 宏编辑器：结构化设计 MacroDef，保存为 trigger_combo v2 资产。
import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import type { MacroDef, TriggerMacroLogic } from '@dl/shared';
import { validateMacroDef } from '@dl/shared';
import { createComboAsset, createComboVersion, getAsset, publishAsset } from '../api/assets';
import { defaultMacro, toMacroLogic } from '../editor/trigger/macro/design';
import { MacroTriggerEditorHost } from '../editor/trigger/editor/hosts/MacroTriggerEditorHost';

export default function TriggerMacroEditor() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [assetId, setAssetId] = useState<string | null>(id ?? null);
  const [name, setName] = useState('新触发器宏');
  const [macro, setMacro] = useState<MacroDef>(() => defaultMacro());
  const [designerKey, setDesignerKey] = useState(0);
  const [message, setMessage] = useState('');
  const [isError, setIsError] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    void getAsset(id)
      .then((detail) => {
        if (cancelled) return;
        setName(detail.name);
        const logic = detail.logic as TriggerMacroLogic | null;
        if (logic && logic.schema_version === 2 && logic.macro) {
          setMacro(logic.macro);
          setDesignerKey((key) => key + 1);
        } else {
          setIsError(true);
          setMessage('该素材是旧版触发器组合，已弃用；请新建触发器宏。');
        }
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setIsError(true);
        setMessage(error instanceof Error ? error.message : String(error));
      });
    return () => {
      cancelled = true;
    };
  }, [id]);

  const save = async (publish: boolean): Promise<void> => {
    const issues = validateMacroDef(macro);
    const errors = issues.filter((issue) => issue.severity === 'error');
    if (errors.length > 0) {
      setIsError(true);
      setMessage(errors.map((issue) => issue.message).join('\n'));
      return;
    }
    setBusy(true);
    try {
      const payload = {
        kind: 'trigger_combo' as const,
        name: name.trim() || '未命名宏',
        logic: toMacroLogic(macro),
      };
      const detail = assetId
        ? await createComboVersion(assetId, payload)
        : await createComboAsset(payload);
      setAssetId(detail.id);
      if (publish) {
        await publishAsset(detail.id);
        setMessage('已保存并发布');
      } else {
        setMessage('已保存为新版本（未发布）');
      }
      setIsError(false);
      if (!id) navigate(`/profile/assets/combo/${detail.id}/edit`, { replace: true });
    } catch (error) {
      setIsError(true);
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-[1400px] space-y-3 p-4 text-slate-200">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-lg font-semibold">触发器宏</h1>
        <input
          className="w-64 rounded border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <span className="text-xs text-slate-500">{assetId ?? '新宏'}</span>
        <span className="flex-1" />
        <button className="text-sm text-slate-400 hover:text-slate-200" onClick={() => navigate(-1)}>
          返回
        </button>
      </div>

      <MacroTriggerEditorHost
        key={`${assetId ?? 'new'}:${designerKey}`}
        initial={macro}
        assetId={assetId}
        onChange={setMacro}
      />

      <div className="flex flex-wrap gap-2">
        <button
          className="rounded bg-sky-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
          disabled={busy}
          onClick={() => void save(false)}
        >
          保存新版本
        </button>
        <button
          className="rounded bg-emerald-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
          disabled={busy}
          onClick={() => void save(true)}
        >
          保存并发布
        </button>
      </div>

      {message && (
        <pre className={`whitespace-pre-wrap text-xs ${isError ? 'text-red-400' : 'text-emerald-400'}`}>
          {message}
        </pre>
      )}
    </div>
  );
}
