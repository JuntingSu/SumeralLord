// 宏编辑器页面：加载/新建宏资产、三区编辑器、保存版本、封面与发布。
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import type {
  AssetDetail,
  ComponentFamily,
  MacroDef,
  MacroKind,
  TriggerComboAssetInput,
  TriggerMacroLogic,
} from '@dl/shared';
import { isTriggerMacroLogic, validateMacroDef } from '@dl/shared';
import { createComboAsset, createComboVersion, getAsset, publishAsset } from '../api/assets';
import { HexCropEditor } from '../components/HexCropEditor';
import { useMacroCatalog } from '../editor/trigger/editor/ui/use-macro-catalog';
import type { EditorDoc, MacroMeta } from '../editor/trigger/editor/model/types';
import { createAllocator, emptyDoc } from '../editor/trigger/editor/model/types';
import { Icon, IconSprite } from '../editor/trigger/macro-editor/Icon';
import { ComponentMacroEditor } from '../editor/trigger/macro-editor/unified/ComponentMacroEditor';
import { TriggerComboEditor } from '../editor/trigger/macro-editor/unified/TriggerComboEditor';
import type { ToastState } from '../editor/trigger/macro-editor/unified/chrome';
import { NewMacroDialog, type NewMacroResult } from '../editor/trigger/macro-editor/NewMacroDialog';
import {
  macroInitFromDef,
  useMacroEditor,
  type MacroEditorInit,
} from '../editor/trigger/macro-editor/use-macro-editor';
import {
  emptyTriggerMacroDraft,
  triggerMacroDraftOf,
  useTriggerMacroDraft,
  type TriggerMacroInit,
} from '../editor/trigger/macro-editor/trigger-mode/session';

interface SessionSeed {
  init: MacroEditorInit;
  /** 触发器组合宏的初始会话；与 init 二选一 */
  trigger?: TriggerMacroInit;
  assetName: string;
  description: string;
  tags: string[];
  cover: string | null;
  detail: AssetDetail | null;
}

function catalogKindLabel(entry: { kind?: string; family?: string }): string {
  if (entry.kind === 'trigger') return '触发器组合';
  if (entry.family === 'condition') return '条件宏';
  if (entry.family === 'effect') return '效果宏';
  if (entry.family === 'value') return '值宏';
  return '宏';
}

function customPreview(url: string | null): string | null {
  if (!url) return null;
  return url.includes('combo-default') ? null : url;
}

function createEmptyMeta(name: string, family: ComponentFamily, kind: MacroKind): MacroMeta {
  return {
    id: `macro_${Date.now().toString(36)}`,
    version: 1,
    schemaVersion: 1,
    kind,
    family,
    slots: [],
    display: {
      label: name,
      template: [{ kind: 'text', text: name }],
    },
    orphanHoles: [],
  };
}

export default function TriggerMacroEditor() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const fromModes = searchParams.get('from') === 'modes';
  const catalog = useMacroCatalog(true);

  const [loading, setLoading] = useState(!!id);
  const [loadError, setLoadError] = useState('');
  const [seed, setSeed] = useState<SessionSeed | null>(null);
  const [sessionKey, setSessionKey] = useState(0);
  const [newOpen, setNewOpen] = useState(!id);
  const [toast, setToast] = useState<ToastState | null>(null);
  const toastTimer = useRef<number | null>(null);
  const previousId = useRef(id);

  const notify = useCallback((message: string, kind: ToastState['kind'] = 'ok') => {
    setToast({ message, kind });
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  useEffect(
    () => () => {
      if (toastTimer.current) window.clearTimeout(toastTimer.current);
    },
    [],
  );

  useEffect(() => {
    if (!id) {
      // 从已有宏切换到“新建”时，清掉旧会话并重新弹出创建对话框。
      if (previousId.current) {
        setSeed(null);
        setNewOpen(true);
      }
      previousId.current = id;
      setLoading(false);
      setLoadError('');
      return;
    }
    previousId.current = id;
    let cancelled = false;
    setLoading(true);
    setLoadError('');
    setSeed(null);
    void getAsset(id)
      .then((detail) => {
        if (cancelled) return;
        if (!isTriggerMacroLogic(detail.logic)) {
          setLoadError('该素材不是 v2 触发器宏；旧版触发器组合已弃用。');
          return;
        }
        const logic = detail.logic as TriggerMacroLogic;
        const trigger =
          logic.macro.kind === 'trigger'
            ? triggerMacroDraftOf(logic.macro, createAllocator())
            : undefined;
        if (trigger) trigger.draft.version = detail.version;
        const init = logic.macro.kind === 'trigger' ? null : macroInitFromDef(logic.macro);
        if (init) init.meta = { ...init.meta, version: detail.version };
        setSeed({
          init: init ?? { doc: emptyDoc(), meta: createEmptyMeta(logic.macro.id, 'effect', 'component') },
          ...(trigger ? { trigger } : {}),
          assetName: detail.name,
          description: logic.description ?? '',
          tags: detail.tags ?? [],
          cover: customPreview(detail.previewUrl),
          detail,
        });
        setSessionKey((key) => key + 1);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setLoadError(error instanceof Error ? error.message : String(error));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [id]);

  const startNew = (result: NewMacroResult): void => {
    if (result.kind === 'trigger') {
      setSeed({
        init: {
          doc: emptyDoc(),
          meta: createEmptyMeta(result.name, 'effect', 'component'),
        },
        trigger: emptyTriggerMacroDraft(createAllocator(), result.name),
        assetName: result.name,
        description: '',
        tags: [],
        cover: null,
        detail: null,
      });
    } else {
      const meta = createEmptyMeta(result.name, result.family, result.kind);
      setSeed({
        init: { doc: emptyDoc(), meta },
        assetName: result.name,
        description: '',
        tags: [],
        cover: null,
        detail: null,
      });
    }
    setSessionKey((key) => key + 1);
    setNewOpen(false);
    setLoadError('');
    if (id) navigate(`/profile/assets/combo/new${fromModes ? '?from=modes' : ''}`);
  };

  const back = (): void => {
    if (fromModes) navigate('/modes');
    else if (id) navigate('/profile/assets');
    else navigate(-1);
  };

  const switchMacro = (nextId: string): void => {
    navigate(`/profile/assets/combo/${nextId}/edit${fromModes ? '?from=modes' : ''}`);
  };

  const createNewFromMenu = (): void => {
    if (!id) {
      setNewOpen(true);
      return;
    }
    navigate(`/profile/assets/combo/new${fromModes ? '?from=modes' : ''}`);
  };

  if (loading) {
    return (
      <div className="mxe-app">
        <IconSprite />
        <div className="mxe-loading">正在加载宏资产…</div>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="mxe-app">
        <IconSprite />
        <div className="mxe-loading" style={{ gap: 12, textAlign: 'center' }}>
          <span>{loadError}</span>
          <button type="button" className="btn" onClick={back}>返回</button>
        </div>
      </div>
    );
  }

  if (!seed) {
    return (
      <div className="mxe-app" style={{ display: 'grid', placeItems: 'center' }}>
        <IconSprite />
        <div className="preview-empty" style={{ maxWidth: 420 }}>
          还没有打开宏。新建一个条件/效果/值宏，或者返回素材库选择已有宏。
          <div className="empty-actions" style={{ marginTop: 12 }}>
            <button type="button" className="btn primary" onClick={() => setNewOpen(true)}>
              <Icon name="plus" size={13} />
              新建宏
            </button>
            <button type="button" className="btn ghost" onClick={back}>返回</button>
          </div>
        </div>
        <NewMacroDialog open={newOpen} onClose={() => setNewOpen(false)} onCreate={startNew} />
      </div>
    );
  }

  return (
    <>
      <MacroEditorSession
        key={sessionKey}
        seed={seed}
        assetId={id ?? null}
        catalog={catalog.mine}
        notify={notify}
        toast={toast}
        onBack={back}
        onSwitch={switchMacro}
        onNew={createNewFromMenu}
        onSaved={(detail) => {
          if (!id) {
            navigate(`/profile/assets/combo/${detail.id}/edit${fromModes ? '?from=modes' : ''}`, {
              replace: true,
            });
          }
        }}
      />
      <NewMacroDialog open={newOpen} onClose={() => setNewOpen(false)} onCreate={startNew} />
    </>
  );
}

function MacroEditorSession(props: {
  seed: SessionSeed;
  assetId: string | null;
  catalog: ReturnType<typeof useMacroCatalog>['mine'];
  notify: (message: string, kind?: ToastState['kind']) => void;
  toast: ToastState | null;
  onBack: () => void;
  onSwitch: (assetId: string) => void;
  onNew: () => void;
  onSaved: (detail: AssetDetail) => void;
}) {
  if (props.seed.trigger) return <TriggerMacroSession {...props} init={props.seed.trigger} />;
  return <ComponentMacroSession {...props} />;
}

function ComponentMacroSession({
  seed,
  assetId,
  catalog,
  notify,
  toast,
  onBack,
  onSwitch,
  onNew,
  onSaved,
}: {
  seed: SessionSeed;
  assetId: string | null;
  catalog: ReturnType<typeof useMacroCatalog>['mine'];
  notify: (message: string, kind?: ToastState['kind']) => void;
  toast: ToastState | null;
  onBack: () => void;
  onSwitch: (assetId: string) => void;
  onNew: () => void;
  onSaved: (detail: AssetDetail) => void;
}) {
  const api = useMacroEditor(seed.init);
  const [assetName, setAssetName] = useState(seed.assetName);
  const [description, setDescription] = useState(seed.description);
  const [tags, setTags] = useState(seed.tags);
  const [cover, setCover] = useState<string | null>(seed.cover);
  const [coverDirty, setCoverDirty] = useState(false);
  const [coverOpen, setCoverOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [savedDetail, setSavedDetail] = useState<AssetDetail | null>(seed.detail);
  const baseline = useRef<string | null>(null);

  const fingerprint = JSON.stringify({
    doc: stripSelection(api.state.doc),
    meta: api.meta,
    assetName,
    description,
    tags,
    cover,
    coverDirty,
  });
  if (baseline.current === null) baseline.current = fingerprint;
  const dirty = baseline.current !== fingerprint;

  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent): void => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  const save = async (publish: boolean): Promise<void> => {
    if (busy) return;
    const errors = api.issues.filter((issue) => issue.severity === 'error');
    if (errors.length > 0) {
      notify(errors.map((issue) => issue.message).join('；'), 'error');
      return;
    }
    const nextVersion = assetId ? (savedDetail?.version ?? api.meta.version) + 1 : 1;
    let macro: MacroDef;
    try {
      macro = api.build(nextVersion);
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error');
      return;
    }
    const defIssues = validateMacroDef(macro).filter((issue) => issue.severity === 'error');
    if (defIssues.length > 0) {
      notify(defIssues.map((issue) => issue.message).join('；'), 'error');
      return;
    }

    const payload: TriggerComboAssetInput = {
      kind: 'trigger_combo',
      name: assetName.trim() || '未命名宏',
      tags,
      logic: {
        schema_version: 2,
        macro,
        ...(description.trim() ? { description: description.trim() } : {}),
      },
      ...(coverDirty ? { preview: cover } : {}),
    };

    setBusy(true);
    try {
      const detail = assetId
        ? await createComboVersion(assetId, payload)
        : await createComboAsset(payload);
      const finalDetail = publish ? await publishAsset(detail.id) : detail;
      setSavedDetail(finalDetail);
      api.setMeta((current) => ({ ...current, version: finalDetail.version }));
      setAssetName(finalDetail.name);
      setTags(finalDetail.tags ?? tags);
      setCover(customPreview(finalDetail.previewUrl) ?? (coverDirty ? cover : null));
      setCoverDirty(false);
      baseline.current = null;
      notify(
        publish ? `已保存并发布 v${finalDetail.version}` : `已保存 v${finalDetail.version}`,
        'ok',
      );
      onSaved(finalDetail);
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <ComponentMacroEditor
        api={api}
        chrome={{
          assetId,
          assetName,
          setAssetName,
          description,
          setDescription,
          tags,
          setTags,
          cover,
          onPickCover: () => setCoverOpen(true),
          onRemoveCover: () => {
            setCover(null);
            setCoverDirty(true);
          },
          dirty,
          busy,
          onBack: () => {
            if (dirty && !window.confirm('当前宏有未保存修改，确定离开？')) return;
            onBack();
          },
          onSave: () => void save(false),
          onPublish: () => void save(true),
          catalog: catalog.map((entry) => ({
            assetId: entry.assetId,
            label: entry.label,
            version: entry.version,
            kindLabel: catalogKindLabel(entry),
          })),
          ...(catalog.length > 0
            ? {
                onSwitch: (next: string) => {
                  if (dirty && !window.confirm('当前宏有未保存修改，确定切换宏？')) return;
                  onSwitch(next);
                },
              }
            : {}),
          onNew: () => {
            if (dirty && !window.confirm('当前宏有未保存修改，确定新建宏？')) return;
            onNew();
          },
          toast,
        }}
      />
      <CropDialog
        open={coverOpen}
        initialSrc={cover}
        onCancel={() => setCoverOpen(false)}
        onConfirm={(dataUrl) => {
          setCover(dataUrl);
          setCoverDirty(true);
          setCoverOpen(false);
          notify('封面临时更新，保存版本后生效', 'ok');
        }}
      />
    </>
  );
}

function TriggerMacroSession({
  init,
  assetId,
  catalog,
  notify,
  toast,
  onBack,
  onSwitch,
  onNew,
  onSaved,
}: {
  init: TriggerMacroInit;
  seed: SessionSeed;
  assetId: string | null;
  catalog: ReturnType<typeof useMacroCatalog>['mine'];
  notify: (message: string, kind?: ToastState['kind']) => void;
  toast: ToastState | null;
  onBack: () => void;
  onSwitch: (assetId: string) => void;
  onNew: () => void;
  onSaved: (detail: AssetDetail) => void;
}) {
  const api = useTriggerMacroDraft(init);
  const [assetName, setAssetName] = useState(init.draft.label || '触发器组合');
  const [description, setDescription] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [savedDetail, setSavedDetail] = useState<AssetDetail | null>(null);
  const baseline = useRef<string | null>(null);

  const fingerprint = JSON.stringify({
    draft: api.draft,
    doc: api.editor.doc,
    assetName,
    description,
    tags,
  });
  if (baseline.current === null) baseline.current = fingerprint;
  const dirty = baseline.current !== fingerprint;

  const save = async (publish: boolean): Promise<void> => {
    if (busy) return;
    const errors = api.issues.filter((issue) => issue.severity === 'error');
    if (errors.length > 0) {
      notify(errors.map((issue) => issue.message).join('；'), 'error');
      return;
    }
    const nextVersion = assetId ? (savedDetail?.version ?? init.draft.version) + 1 : 1;
    let macro;
    try {
      macro = api.build(nextVersion);
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error');
      return;
    }
    const defIssues = validateMacroDef(macro).filter((issue) => issue.severity === 'error');
    if (defIssues.length > 0) {
      notify(defIssues.map((issue) => issue.message).join('；'), 'error');
      return;
    }
    const payload: TriggerComboAssetInput = {
      kind: 'trigger_combo',
      name: assetName.trim() || '触发器组合',
      tags,
      logic: {
        schema_version: 2,
        macro,
        ...(description.trim() ? { description: description.trim() } : {}),
      },
    };
    setBusy(true);
    try {
      const detail = assetId ? await createComboVersion(assetId, payload) : await createComboAsset(payload);
      const finalDetail = publish ? await publishAsset(detail.id) : detail;
      setSavedDetail(finalDetail);
      setAssetName(finalDetail.name);
      setTags(finalDetail.tags ?? tags);
      baseline.current = null;
      notify(publish ? `已保存并发布 v${finalDetail.version}` : `已保存 v${finalDetail.version}`, 'ok');
      onSaved(finalDetail);
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <TriggerComboEditor
      api={api}
      onLabelChange={(label) => api.setDraft((draft) => ({ ...draft, label }))}
      chrome={{
        assetId,
        assetName,
        setAssetName,
        description,
        setDescription,
        tags,
        setTags,
        cover: null,
        onPickCover: () => undefined,
        onRemoveCover: () => undefined,
        dirty,
        busy,
        onBack: () => {
          if (dirty && !window.confirm('当前组合有未保存修改，确定离开？')) return;
          onBack();
        },
        onSave: () => void save(false),
        onPublish: () => void save(true),
        catalog: catalog.map((entry) => ({
          assetId: entry.assetId,
          label: entry.label,
          version: entry.version,
          kindLabel: catalogKindLabel(entry),
        })),
        ...(catalog.length > 0
          ? {
              onSwitch: (next: string) => {
                if (dirty && !window.confirm('当前组合有未保存修改，确定切换宏？')) return;
                onSwitch(next);
              },
            }
          : {}),
        onNew: () => {
          if (dirty && !window.confirm('当前组合有未保存修改，确定新建宏？')) return;
          onNew();
        },
        toast,
      }}
    />
  );
}

function CropDialog({
  open,
  initialSrc,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  initialSrc: string | null;
  onCancel: () => void;
  onConfirm: (dataUrl: string) => void;
}) {
  const ref = useRef<HTMLDialogElement | null>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      className="mxe-dialog"
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
      style={{ maxWidth: 560 }}
    >
      <div className="mxe-app" style={{ display: 'contents' }}>
      <div className="dlg-head">
        <Icon name="image" size={16} />
        <div className="dlg-title">预览图 · 4:3</div>
      </div>
      <div className="mxe-crop-body">
        {open && (
          <HexCropEditor
            shape="rect"
            aspect={4 / 3}
            outputWidth={480}
            outputHeight={360}
            initialSrc={initialSrc}
            confirmLabel="使用此封面"
            onConfirm={onConfirm}
            onCancel={onCancel}
          />
        )}
      </div>
      </div>
    </dialog>
  );
}

function stripSelection(doc: EditorDoc): Omit<EditorDoc, 'selection'> {
  const { selection: _selection, ...rest } = doc;
  return rest;
}
