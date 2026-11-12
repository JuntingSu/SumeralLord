// 链路验收调试入口：写入 TriggerDefV4 与按版本导入宏资产。
import { useState } from 'react';
import { useEditorStore } from '../../store/editorStore';
import { getAssetVersion } from '../../../api/assets';
import {
  appendTriggerToMap,
  mergeMacroIntoMap,
  normalizeImportedMacro,
  parseTriggerJson,
} from '../model/debug-import';

const SAMPLE_TRIGGER = `{
  "id": "cp1_turn_start",
  "priority": 0,
  "once": true,
  "when": {
    "op": "turn_start",
    "params": { "turn": { "kind": "literal", "type": "int", "value": 1 } }
  },
  "effects": [
    {
      "op": "spawn_soldier",
      "params": {
        "tile": { "kind": "literal", "type": "tile", "value": 0 },
        "force": { "kind": "literal", "type": "seat", "value": 1 },
        "strength": { "kind": "literal", "type": "int", "value": 2 },
        "movement": { "kind": "literal", "type": "bool", "value": false }
      }
    }
  ]
}`;

export function TriggerDebugPanel() {
  const setStatus = useEditorStore((s) => s.setStatus);
  const [open, setOpen] = useState(false);
  const [triggerJson, setTriggerJson] = useState(SAMPLE_TRIGGER);
  const [assetId, setAssetId] = useState('');
  const [assetVersion, setAssetVersion] = useState('1');
  const [busy, setBusy] = useState(false);

  const writeTrigger = (): void => {
    const map = useEditorStore.getState().map;
    if (!map) {
      setStatus('没有地图，无法写入触发器', 'error');
      return;
    }
    const parsed = parseTriggerJson(triggerJson);
    if (!parsed.ok) {
      setStatus(parsed.message, 'error');
      return;
    }
    useEditorStore.getState().commit((current) => appendTriggerToMap(current, parsed.value));
    setStatus(`已写入触发器「${parsed.value.id}」`);
  };

  const importMacro = async (): Promise<void> => {
    const map = useEditorStore.getState().map;
    if (!map) {
      setStatus('没有地图，无法导入宏', 'error');
      return;
    }
    const id = assetId.trim();
    const version = Number(assetVersion);
    if (!id) {
      setStatus('请输入宏资产 id', 'error');
      return;
    }
    if (!Number.isInteger(version) || version < 1) {
      setStatus('版本号必须是 ≥ 1 的整数', 'error');
      return;
    }
    setBusy(true);
    try {
      const detail = await getAssetVersion(id, version);
      const normalized = normalizeImportedMacro(detail.logic, detail.version);
      if (!normalized.ok) {
        setStatus(normalized.message, 'error');
        return;
      }
      const macro = normalized.value;
      const exists = (map.macros ?? []).some(
        (entry) => entry.id === macro.id && entry.version === macro.version,
      );
      if (exists) {
        setStatus(`地图已包含宏「${macro.id}@${macro.version}」`);
        return;
      }
      useEditorStore.getState().commit((current) => {
        mergeMacroIntoMap(current, macro);
      });
      setStatus(`已导入宏「${macro.id}@${macro.version}」`);
    } catch (error) {
      setStatus(`导入宏失败：${error instanceof Error ? error.message : String(error)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="tws-debug">
      <button type="button" className="tws-mini" onClick={() => setOpen((value) => !value)}>
        调试导入 {open ? '▾' : '▸'}
      </button>
      {open ? (
        <div className="tws-debug-body">
          <section className="tws-section">
            <h4>写入触发器 JSON</h4>
            <textarea
              className="tws-textarea"
              value={triggerJson}
              spellCheck={false}
              onChange={(event) => setTriggerJson(event.target.value)}
            />
            <button type="button" className="tws-primary" onClick={writeTrigger}>
              写入地图
            </button>
          </section>
          <section className="tws-section">
            <h4>导入宏资产</h4>
            <div className="tws-add-row">
              <input
                className="tws-input"
                placeholder="assetId（t_xxxxxxxx）"
                value={assetId}
                onChange={(event) => setAssetId(event.target.value)}
              />
              <input
                className="tws-input tws-num"
                type="number"
                min={1}
                value={assetVersion}
                onChange={(event) => setAssetVersion(event.target.value)}
              />
              <button type="button" disabled={busy} onClick={() => void importMacro()}>
                {busy ? '导入中…' : '导入宏'}
              </button>
            </div>
            <p className="tws-hint">按 id@version 去重；旧版 v1 组合资产会被拒绝。</p>
          </section>
        </div>
      ) : null}
    </div>
  );
}
