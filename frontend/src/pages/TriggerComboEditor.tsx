// 触发器组合编辑器：第三区（组合信息）/ 第一区（片段构建）/ 第二区（对外输入）。
// 端到端素材流程：新建、保存新版本；暂不做地图编辑器导入。
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  normalizeTriggerComboLogic,
  validateTriggerComboLogic,
} from '@dl/shared';
import type { AssetDetail, TriggerComboLogic } from '@dl/shared';
import { createComboAsset, createComboVersion, getAsset } from '../api/assets';
import { useAuth } from '../stores/auth';
import { createComboWorkspace } from '../editor/combo/combo-store';
import { ComboWorkspaceHost } from '../editor/combo/ComboWorkspaceHost';
import { ComboScriptPanel } from '../editor/combo/ComboScriptPanel';
import { ComboInputEditor } from '../editor/combo/ComboInputEditor';
import { ComboParamSettings } from '../editor/combo/ComboParamSettings';
import { ComboMetaPanel } from '../editor/combo/ComboMetaPanel';
import { ComboAttachmentPanel } from '../editor/combo/ComboAttachmentPanel';
import { HexCropEditor } from '../components/HexCropEditor';
import { TriggerWorkspaceProvider } from '../editor/trigger/workspace-context';
import '../editor/trigger/trigger.css';
import '../editor/combo/combo.css';

const KIND_LABEL: Record<string, string> = {
  condition: '条件组合',
  effect: '效果组合',
  value: '值组合',
};

const COMBO_DEFAULT_IMAGE = '/static/combo-default.svg';

export default function TriggerComboEditor() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const fromModes = searchParams.get('from') === 'modes';
  const backTo = fromModes ? '/modes' : '/profile/assets';
  const user = useAuth((s) => s.user);

  const workspace = useMemo(() => createComboWorkspace(), []);
  const store = workspace.store;
  const comboKind = store((s: any) => s.comboKind) as string;
  const storeDirty = store((s: any) => s.dirty) as boolean;

  const [savedAsset, setSavedAsset] = useState<AssetDetail | null>(null);
  const [kindChosen, setKindChosen] = useState(false);
  const [loading, setLoading] = useState(!!id);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);
  const [attachmentSrc, setAttachmentSrc] = useState<string | null>(COMBO_DEFAULT_IMAGE);
  const [attachmentData, setAttachmentData] = useState<string | null>(null);
  const [attachmentChanged, setAttachmentChanged] = useState(false);
  const [cropping, setCropping] = useState(false);
  const dirty = storeDirty || attachmentChanged;

  useEffect(() => {
    let alive = true;
    setError('');
    setNotice('');
    setLoadError('');
    if (!id) {
      store.getState().resetForNew('condition');
      store.getState().setSavedAsset(null);
      setSavedAsset(null);
      setKindChosen(false);
      setLoading(false);
      setAttachmentSrc(COMBO_DEFAULT_IMAGE);
      setAttachmentData(null);
      setAttachmentChanged(false);
      setCropping(false);
      return () => {
        alive = false;
      };
    }
    setLoading(true);
    getAsset(id)
      .then((detail) => {
        if (!alive) return;
        if (detail.kind !== 'trigger_combo') {
          setLoadError('该素材不是触发器组合');
          setLoading(false);
          return;
        }
        const logic = detail.logic as TriggerComboLogic | null;
        if (!logic) {
          setLoadError('组合逻辑数据损坏');
          setLoading(false);
          return;
        }
        const normalized = normalizeTriggerComboLogic(logic);
        const validation = normalized ? validateTriggerComboLogic(normalized) : '组合逻辑数据损坏';
        if (!normalized || validation) {
          setLoadError(validation || '组合逻辑数据损坏');
          setLoading(false);
          return;
        }
        store.getState().loadFromLogic(normalized, detail.name);
        store.getState().setSavedAsset(detail as unknown as Record<string, unknown>);
        setSavedAsset(detail);
        setKindChosen(true);
        setLoading(false);
        setAttachmentSrc(detail.previewUrl ?? detail.iconUrl ?? COMBO_DEFAULT_IMAGE);
        setAttachmentData(null);
        setAttachmentChanged(false);
        setCropping(false);
      })
      .catch((err: unknown) => {
        if (!alive) return;
        setLoadError(err instanceof Error ? err.message : '素材加载失败');
        setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [id, store]);

  useEffect(() => {
    if (!dirty) return;
    const handler = (e: BeforeUnloadEvent): void => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirty]);

  const env = useMemo(
    () => ({
      store,
      runtime: workspace.runtime,
      map: null,
      terrainMeta: {},
      relaxed: true,
    }),
    [store, workspace],
  );

  const onSave = async (): Promise<void> => {
    const state = store.getState();
    const validation = state.validateForSave();
    if (validation) {
      setError(validation);
      return;
    }
    if (saving) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const logic = state.toLogic() as TriggerComboLogic;
      const payload = {
        kind: 'trigger_combo' as const,
        name: state.meta.name.trim(),
        tags: [] as string[],
        logic,
        ...(attachmentChanged && attachmentData ? { preview: attachmentData } : {}),
      };
      if (id) {
        const detail = await createComboVersion(id, payload);
        setSavedAsset(detail);
        store.getState().setSavedAsset(detail as unknown as Record<string, unknown>);
        store.getState().markClean();
        setAttachmentSrc(detail.previewUrl ?? detail.iconUrl ?? COMBO_DEFAULT_IMAGE);
        setAttachmentData(null);
        setAttachmentChanged(false);
        setNotice(`已保存为 v${detail.version}（未发布）`);
      } else {
        const detail = await createComboAsset(payload);
        navigate(`/profile/assets/combo/${detail.id}/edit${fromModes ? '?from=modes' : ''}`, {
          replace: true,
        });
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-900 text-sm text-slate-400">
        加载触发器组合…
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-slate-900 text-white">
        <p className="text-sm text-red-300">{loadError}</p>
        <Link
          to={backTo}
          className="rounded bg-slate-700 px-4 py-2 text-sm hover:bg-slate-600"
        >
          ← 返回{fromModes ? '模式选择' : '素材库'}
        </Link>
      </div>
    );
  }

  return (
    <div className="new-map-editor combo-editor">
      <header className="combo-header">
        <div className="combo-header-left">
          <Link className="combo-back" to={backTo}>
            ← {fromModes ? '模式选择' : '素材库'}
          </Link>
          <h1>{id ? '编辑触发器组合' : '新建触发器组合'}</h1>
          {kindChosen ? <span className="combo-status">{KIND_LABEL[comboKind]}</span> : null}
        </div>
        <div className="combo-header-right">
          <span className="combo-status">
            {dirty ? (
              <>
                <span className="combo-dirty-dot" />
                未保存 ·{' '}
              </>
            ) : null}
            {savedAsset
              ? `v${savedAsset.version} · ${savedAsset.published ? '已发布' : '未发布'}`
              : '尚未保存'}
          </span>
          <button
            type="button"
            className="tws-primary combo-save-btn"
            disabled={saving || !kindChosen}
            onClick={() => void onSave()}
          >
            {saving ? '保存中…' : '保存'}
          </button>
        </div>
      </header>

      {!kindChosen ? (
        <div className="combo-kind-picker">
          <h2>选择组合类型</h2>
          <p className="combo-muted">组合类型创建后不可修改。</p>
          <div className="combo-kind-grid">
            <button
              type="button"
              className="combo-kind-card"
              onClick={() => {
                store.getState().resetForNew('condition');
                setKindChosen(true);
              }}
            >
              <strong>条件组合</strong>
              <span>一组条件（断言/分组），作为地图触发器的一个条件组件使用。</span>
            </button>
            <button
              type="button"
              className="combo-kind-card"
              onClick={() => {
                store.getState().resetForNew('effect');
                setKindChosen(true);
              }}
            >
              <strong>效果组合</strong>
              <span>一组有序效果，作为地图触发器的一个效果组件整体展开。</span>
            </button>
            <button
              type="button"
              className="combo-kind-card"
              onClick={() => {
                store.getState().resetForNew('value');
                setKindChosen(true);
              }}
            >
              <strong>值组合</strong>
              <span>一个可复用的值组件，可带对外参数，用于其它触发器的参数槽。</span>
            </button>
          </div>
        </div>
      ) : (
        <TriggerWorkspaceProvider value={env}>
          <ComboWorkspaceHost workspace={workspace} />
          <div className="combo-body">
            <div className="combo-left-stack">
              <ComboAttachmentPanel src={attachmentSrc} onEdit={() => setCropping(true)} />
              <section className="combo-area combo-area-meta">
                <div className="combo-area-head">
                  第三区 · 组合信息 <span>名称 / 简介 / 状态</span>
                </div>
                <div className="combo-area-body">
                  <ComboMetaPanel
                    author={savedAsset?.author ?? user?.username ?? '—'}
                    savedAsset={savedAsset}
                    error={error}
                    notice={notice}
                  />
                </div>
              </section>
            </div>

            <section className="combo-area combo-area-script">
              <div className="combo-area-head">
                第一区 · {KIND_LABEL[comboKind] || '片段'}
                <span>先填满组件参数，再把参数 chip 拖进需要暴露的槽</span>
              </div>
              <div className="combo-area-body">
                <ComboScriptPanel />
              </div>
            </section>

            <section className="combo-area combo-area-input">
              <div className="combo-area-head">
                第二区 · 对外输入 <span>文本与参数设置</span>
              </div>
              <div className="combo-area-body">
                <ComboInputEditor />
                <ComboParamSettings />
              </div>
            </section>
          </div>
        </TriggerWorkspaceProvider>
      )}

      {cropping ? (
        <div className="combo-overlay" onClick={() => setCropping(false)}>
          <div className="combo-crop-dialog" onClick={(e) => e.stopPropagation()}>
            <div className="combo-dialog-head">
              <strong>裁切附图（4:3）</strong>
              <button type="button" className="tws-mini" onClick={() => setCropping(false)}>
                ×
              </button>
            </div>
            <div className="combo-crop-body">
              <HexCropEditor
                shape="rect"
                aspect={4 / 3}
                outputWidth={480}
                outputHeight={360}
                initialSrc={attachmentSrc}
                confirmLabel="使用这张附图"
                onConfirm={(dataUrl) => {
                  setAttachmentSrc(dataUrl);
                  setAttachmentData(dataUrl);
                  setAttachmentChanged(true);
                  setCropping(false);
                }}
                onCancel={() => setCropping(false)}
              />
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
