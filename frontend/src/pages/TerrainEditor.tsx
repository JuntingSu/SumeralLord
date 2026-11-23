// 地形编辑器：左侧工具、中间操作区、右侧基础信息与五属性。
// 保存即新增版本；发布只发布当前版本。触发器规则本期只占位。
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  ASSET_COUNTER_MAX,
  ASSET_SCHEMA_VERSION,
  TERRAIN_RULES_V4_VERSION,
  normalizeTerrainLogic,
  standardReachOffsets,
  validateTerrainDraft,
} from '@dl/shared';
import type {
  AssetDetail,
  BuiltinTerrainKind,
  TerrainConnectivity,
  TerrainInactivityKind,
  TerrainLogic,
} from '@dl/shared';
import { createTerrainAsset, createTerrainVersion, getAsset, getAssetVersion, publishAsset } from '../api/assets';
import { useAuth } from '../stores/auth';
import { HexCropEditor } from '../components/HexCropEditor';
import { NeighborEditor } from '../components/NeighborEditor';
import { TerrainTriggerEditorHost } from '../editor/trigger/editor/hosts/TerrainTriggerEditorHost';

type Tool = 'none' | 'image' | 'neighbor' | 'rules';
type ImageTab = 'texture' | 'preview';

interface Draft {
  name: string;
  tags: string[];
  logic: TerrainLogic;
  textureSrc: string | null;
  previewSrc: string | null;
  textureData: string | null;
  previewData: string | null;
  textureChanged: boolean;
  previewChanged: boolean;
}

const CONNECTIVITY_OPTIONS: Array<{ value: TerrainConnectivity; label: string }> = [
  { value: 'NORMAL', label: '可以通电，也可以断电' },
  { value: 'HALF', label: '始终断电' },
  { value: 'FULL_LINK', label: '始终通电' },
  { value: 'FULL_BREAK', label: '不可进入' },
];

const INACTIVITY_OPTIONS: Array<{ value: '' | TerrainInactivityKind; label: string }> = [
  { value: 'plain', label: '平原' },
  { value: 'city', label: '据点' },
  { value: 'ocean', label: '海洋' },
  { value: 'mountain', label: '山地' },
  { value: 'void', label: '虚空' },
  { value: 'any', label: '任意' },
  { value: '', label: '无' },
];

const LIKE_OPTIONS: Array<{ value: '' | BuiltinTerrainKind; label: string }> = [
  { value: 'plain', label: '平原' },
  { value: 'city', label: '据点' },
  { value: 'ocean', label: '海洋' },
  { value: 'mountain', label: '山地' },
  { value: 'void', label: '虚空' },
  { value: '', label: '无' },
];

const STRONGHOLD_OPTIONS = [
  { value: 'false', label: '非据点' },
  { value: 'true', label: '据点' },
] as const;

// 与地图编辑器「地图信息」栏一致：12px 文本、84px 标签、4px 圆角、4/6px 内边距
const FROW_CLASS = 'mb-1.5 flex items-center gap-1.5';
const FLABEL_CLASS = 'w-[84px] flex-none text-[13px] text-slate-400';
const FIELD_CLASS =
  'min-w-0 flex-1 rounded border border-slate-700 bg-[#1b1e26] px-1.5 py-1 text-xs text-slate-200 outline-none focus:border-emerald-500';
const READONLY_CLASS =
  'min-w-0 flex-1 cursor-default rounded border border-slate-700 bg-[#1b1e26] px-1.5 py-1 text-xs text-slate-500 outline-none';
const SMALL_BUTTON_CLASS =
  'flex-none rounded border border-slate-700 bg-slate-700 px-1.5 py-1 text-xs text-slate-200 hover:bg-slate-600 disabled:opacity-50';
const PREVIEW_HEX_CLIP = 'polygon(50% 0%, 100% 25%, 100% 75%, 50% 100%, 0% 75%, 0% 25%)';

function defaultLogic(): TerrainLogic {
  return {
    schema_version: ASSET_SCHEMA_VERSION,
    connectivity: 'NORMAL',
    is_stronghold: false,
    counter: 1,
    inactivity: { enter: 'ocean', contact: null },
    like: null,
    reach_in: standardReachOffsets(),
    reach_out: standardReachOffsets(),
    style: { color: '#4a5d3a', transparent: false },
    rule_schema_version: TERRAIN_RULES_V4_VERSION,
    rules: [],
  };
}

function defaultDraft(): Draft {
  return {
    name: '',
    tags: [],
    logic: defaultLogic(),
    textureSrc: null,
    previewSrc: null,
    textureData: null,
    previewData: null,
    textureChanged: false,
    previewChanged: false,
  };
}

export default function TerrainEditor({ readOnly = false }: { readOnly?: boolean }) {
  const { id: assetId } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const fromModes = searchParams.get('from') === 'modes';
  const fromMapEditor = searchParams.get('from') === 'mapeditor';
  const versionParam = Number(searchParams.get('version'));
  const pinnedVersion =
    Number.isInteger(versionParam) && versionParam > 0 ? versionParam : null;
  const user = useAuth((s) => s.user);

  const [draft, setDraft] = useState<Draft>(defaultDraft);
  const [savedAsset, setSavedAsset] = useState<AssetDetail | null>(null);
  const [dirty, setDirty] = useState(false);
  const [activeTool, setActiveTool] = useState<Tool>('none');
  const [imageTab, setImageTab] = useState<ImageTab>('texture');
  const [tagText, setTagText] = useState('');
  const [loading, setLoading] = useState(!!assetId);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    setError('');
    setNotice('');
    setActiveTool('none');
    if (!assetId) {
      setDraft(defaultDraft());
      setTagText('');
      setSavedAsset(null);
      setDirty(false);
      setLoading(false);
      setLoadError('');
      return () => {
        alive = false;
      };
    }
    setLoading(true);
    setLoadError('');
    (pinnedVersion ? getAssetVersion(assetId, pinnedVersion) : getAsset(assetId))
      .then((detail) => {
        if (!alive) return;
        if (detail.kind !== 'terrain' || !detail.logic) {
          setLoadError('该素材类型暂不支持编辑');
          setLoading(false);
          return;
        }
        const logic = normalizeTerrainLogic(detail.logic);
        if (!logic) {
          setLoadError('该地形使用旧版规则，当前版本不支持编辑；请新建地形并重新配置');
          setLoading(false);
          return;
        }
        setSavedAsset(detail);
        setDraft({
          name: detail.name,
          tags: detail.tags,
          logic,
          textureSrc: detail.iconUrl,
          previewSrc: detail.previewUrl,
          textureData: null,
          previewData: null,
          textureChanged: false,
          previewChanged: false,
        });
        setTagText(detail.tags.join(', '));
        setDirty(false);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (!alive) return;
        setLoadError(err instanceof Error ? err.message : '素材加载失败');
        setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [assetId, pinnedVersion]);

  // 有未保存修改时，刷新/关闭页面先确认
  useEffect(() => {
    if (!dirty) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirty]);

  const updateDraft = (patch: Partial<Draft>) => {
    if (readOnly) return;
    setDraft((d) => ({ ...d, ...patch }));
    setDirty(true);
  };

  const updateLogic = (patch: Partial<TerrainLogic>) => {
    if (readOnly) return;
    setDraft((d) => ({ ...d, logic: { ...d.logic, ...patch } }));
    setDirty(true);
  };

  const setInactivity = (field: 'enter' | 'contact', value: string) => {
    updateLogic({
      inactivity: {
        ...draft.logic.inactivity,
        [field]: value === '' ? null : (value as TerrainInactivityKind),
      },
    });
  };

  const setLike = (value: string) => {
    updateLogic({ like: value === '' ? null : (value as BuiltinTerrainKind) });
  };

  const handleTagText = (value: string) => {
    setTagText(value);
    updateDraft({
      tags: value
        .split(/[,，]/)
        .map((t) => t.trim())
        .filter(Boolean),
    });
  };

  const applySaved = (detail: AssetDetail) => {
    setSavedAsset(detail);
    setDraft((d) => ({
      ...d,
      textureSrc: detail.iconUrl,
      previewSrc: detail.previewUrl,
      textureData: null,
      previewData: null,
      textureChanged: false,
      previewChanged: false,
    }));
    setDirty(false);
  };

  const onSave = async () => {
    const validation = validateTerrainDraft({
      name: draft.name,
      tags: draft.tags,
      logic: draft.logic,
    });
    if (validation) {
      setError(validation);
      return;
    }
    setSaving(true);
    setError('');
    setNotice('');
    const input = {
      name: draft.name.trim(),
      tags: draft.tags,
      logic: draft.logic,
      ...(draft.textureChanged ? { texture: draft.textureData } : {}),
      ...(draft.previewChanged ? { preview: draft.previewData } : {}),
    };
    try {
      if (assetId) {
        const detail = await createTerrainVersion(assetId, input);
        applySaved(detail);
        setNotice(`已保存为 v${detail.version}（未发布）`);
      } else {
        const detail = await createTerrainAsset(input);
        navigate(`/profile/assets/${detail.id}/edit${fromModes ? '?from=modes' : ''}`, {
          replace: true,
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const onPublish = async () => {
    if (!savedAsset) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const detail = await publishAsset(savedAsset.id);
      applySaved(detail);
      setNotice(`已发布 v${detail.version}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '发布失败');
    } finally {
      setSaving(false);
    }
  };

  const neighborSummary = useMemo(
    () => `进入 ${draft.logic.reach_in.length} 个 · 离开 ${draft.logic.reach_out.length} 个`,
    [draft.logic.reach_in.length, draft.logic.reach_out.length],
  );

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-900 text-sm text-slate-400">
        加载素材…
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-slate-900 text-white">
        <p className="text-sm text-red-300">{loadError}</p>
        <Link to="/profile/assets" className="rounded bg-slate-700 px-4 py-2 text-sm hover:bg-slate-600">
          ← 返回素材库
        </Link>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen flex-col bg-slate-900 text-white lg:h-dvh lg:overflow-hidden">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-700 px-4 py-2.5 lg:px-6">
        <div className="flex flex-wrap items-center gap-3">
          {readOnly ? (
            <button
              type="button"
              onClick={() => {
                if (fromMapEditor) navigate('/mapeditor');
                else navigate(-1);
              }}
              className="rounded bg-slate-700 px-3 py-1 text-sm text-slate-200 hover:bg-slate-600"
            >
              ← 返回
            </button>
          ) : (
            <Link
              to={fromModes ? '/modes' : '/profile/assets'}
              className="rounded bg-slate-700 px-3 py-1 text-sm text-slate-200 hover:bg-slate-600"
            >
              {fromModes ? '← 模式选择' : '← 素材库'}
            </Link>
          )}
          <h1 className="text-sm font-medium text-slate-300">
            {readOnly ? '浏览地形' : assetId ? '编辑地形' : '新建地形'}
          </h1>
          {savedAsset ? (
            <span className="text-xs text-slate-400">
              v{savedAsset.version} · {savedAsset.published ? '已发布' : '未发布'}
              {!readOnly && dirty ? ' · 有未保存修改' : ''}
            </span>
          ) : (
            <span className="text-xs text-slate-500">未保存</span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {!readOnly && savedAsset && !savedAsset.published ? (
            <button
              type="button"
              disabled={saving || dirty}
              title={dirty ? '请先保存当前修改' : '发布已保存的当前版本'}
              onClick={() => void onPublish()}
              className="rounded bg-amber-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-amber-500 disabled:cursor-not-allowed disabled:opacity-50"
            >
              发布当前版本
            </button>
          ) : null}
          {!readOnly ? (
            <button
              type="button"
              disabled={saving || !draft.name.trim()}
              onClick={() => void onSave()}
              className="rounded bg-emerald-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {saving ? '保存中…' : '保存'}
            </button>
          ) : null}
        </div>
      </header>

      {error || notice ? (
        <div
          className={`shrink-0 border-b px-4 py-1.5 text-sm lg:px-6 ${
            error
              ? 'border-red-900/60 bg-red-900/30 text-red-200'
              : 'border-emerald-900/60 bg-emerald-900/30 text-emerald-200'
          }`}
          role={error ? 'alert' : 'status'}
        >
          {error || notice}
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <aside className="flex shrink-0 flex-col gap-2 border-b border-slate-700 p-2 lg:w-56 lg:border-b-0 lg:border-r">
          {/* 左上角：当前地块编辑预览（主贴图填满预览窗 + (75%,75%) 处一个 1/4 缩略图） */}
          <div>
            <div className="mb-1 text-[11px] text-slate-500">编辑预览</div>
            <div className="relative mx-auto aspect-[8/9] w-full max-w-[18rem] overflow-hidden rounded border border-slate-700 bg-slate-950">
              {draft.textureSrc ? (
                <>
                  <img
                    src={draft.textureSrc}
                    alt=""
                    className="absolute inset-0 h-full w-full object-contain"
                  />
                  <img
                    src={draft.textureSrc}
                    alt=""
                    className="absolute left-3/4 top-3/4 h-1/4 w-1/4 -translate-x-1/2 -translate-y-1/2 object-contain"
                  />
                </>
              ) : (
                <>
                  <div
                    className="absolute inset-0 h-full w-full"
                    style={{ backgroundColor: draft.logic.style.color, clipPath: PREVIEW_HEX_CLIP }}
                  />
                  <div
                    className="absolute left-3/4 top-3/4 h-1/4 w-1/4 -translate-x-1/2 -translate-y-1/2"
                    style={{ backgroundColor: draft.logic.style.color, clipPath: PREVIEW_HEX_CLIP }}
                  />
                </>
              )}
            </div>
          </div>

          {/* 左下角：三个工具按钮；再次点击当前工具返回预览 */}
          <div className="mt-auto flex flex-wrap gap-1 lg:flex-col">
            {(
              [
                ...(readOnly ? [] : [{ key: 'image' as Tool, label: '📷 上传图片' }]),
                { key: 'neighbor' as Tool, label: '🔗 邻居关系' },
                { key: 'rules' as Tool, label: `⚡ 触发器规则${draft.logic.rules.length ? `（${draft.logic.rules.length}）` : ''}` },
              ] as Array<{ key: Tool; label: string }>
            ).map((tool) => (
              <button
                key={tool.key}
                type="button"
                aria-pressed={activeTool === tool.key}
                title={activeTool === tool.key ? '再次点击返回预览' : undefined}
                onClick={() => setActiveTool(activeTool === tool.key ? 'none' : tool.key)}
                className={`flex-1 whitespace-nowrap rounded border px-2 py-1.5 text-left text-xs lg:w-full lg:flex-none ${
                  activeTool === tool.key
                    ? 'border-emerald-500 bg-emerald-600 text-white'
                    : 'border-slate-700 bg-slate-800 text-slate-300 hover:bg-slate-700'
                }`}
              >
                {tool.label}
              </button>
            ))}
          </div>
        </aside>

        <section className="flex min-h-[420px] min-w-0 flex-1 flex-col p-3 lg:min-h-0">
          {activeTool === 'image' ? (
            <div className="flex h-full min-h-0 flex-col gap-2">
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setImageTab('texture')}
                  className={`rounded px-3 py-1.5 text-sm ${
                    imageTab === 'texture'
                      ? 'bg-slate-600 text-white'
                      : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                  }`}
                >
                  主贴图
                </button>
                <button
                  type="button"
                  onClick={() => setImageTab('preview')}
                  className={`rounded px-3 py-1.5 text-sm ${
                    imageTab === 'preview'
                      ? 'bg-slate-600 text-white'
                      : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                  }`}
                >
                  预览图（可选）
                </button>
                <span className="self-center text-xs text-slate-500">
                  预览图留空时使用主贴图缩放
                </span>
              </div>
              <HexCropEditor
                key={imageTab}
                initialSrc={imageTab === 'texture' ? draft.textureSrc : draft.previewSrc}
                confirmLabel={imageTab === 'texture' ? '使用为主贴图' : '使用为预览图'}
                onCancel={() => setActiveTool('none')}
                onConfirm={(dataUrl) => {
                  if (imageTab === 'texture') {
                    updateDraft({ textureSrc: dataUrl, textureData: dataUrl, textureChanged: true });
                  } else {
                    updateDraft({ previewSrc: dataUrl, previewData: dataUrl, previewChanged: true });
                  }
                  setActiveTool('none');
                }}
              />
            </div>
          ) : activeTool === 'neighbor' ? (
            <NeighborEditor
              readOnly={readOnly}
              initialReachIn={draft.logic.reach_in}
              initialReachOut={draft.logic.reach_out}
              centerSrc={draft.textureSrc}
              centerColor={draft.logic.style.color}
              onCancel={() => setActiveTool('none')}
              onSave={(lists) => {
                if (readOnly) {
                  setActiveTool('none');
                  return;
                }
                updateLogic({ reach_in: lists.reach_in, reach_out: lists.reach_out });
                setActiveTool('none');
              }}
            />
          ) : activeTool === 'rules' ? (
            <TerrainTriggerEditorHost
              key={`${assetId ?? 'new'}:${savedAsset?.version ?? 0}`}
              rules={draft.logic.rules}
              readOnly={readOnly}
              onChange={(rules) => updateLogic({ rules })}
            />
          ) : (
            <div className="flex h-full items-center justify-center">
              <p className="text-sm text-slate-500">从左侧底部选择工具开始编辑</p>
            </div>
          )}
        </section>

        <aside className="w-full shrink-0 overflow-y-auto border-t border-slate-700 p-2.5 lg:w-80 lg:border-l lg:border-t-0">
          <fieldset disabled={readOnly} className="m-0 min-w-0 border-0 p-0">
          <section>
            <h2 className="mb-1.5 text-xs font-semibold tracking-[1px] text-slate-400">信息</h2>

            <div className={FROW_CLASS}>
              <label className={FLABEL_CLASS}>地形名</label>
              <input
                value={draft.name}
                maxLength={32}
                onChange={(e) => updateDraft({ name: e.target.value })}
                placeholder="例如：沼泽"
                className={FIELD_CLASS}
              />
            </div>

            <div className={FROW_CLASS}>
              <label className={FLABEL_CLASS}>地形 ID</label>
              <input
                readOnly
                value={savedAsset?.id ?? assetId ?? '保存后生成'}
                className={READONLY_CLASS}
              />
            </div>

            <div className={FROW_CLASS}>
              <label className={FLABEL_CLASS}>作者</label>
              <input
                readOnly
                value={savedAsset?.author ?? user?.username ?? '—'}
                className={READONLY_CLASS}
              />
            </div>

            <div className={FROW_CLASS}>
              <label className={FLABEL_CLASS}>标签</label>
              <input
                value={tagText}
                maxLength={80}
                onChange={(e) => handleTagText(e.target.value)}
                placeholder="2人, 1v1"
                className={FIELD_CLASS}
              />
            </div>
          </section>

          <section className="mt-3 border-t border-slate-700 pt-3">
            <h2 className="mb-1.5 text-xs font-semibold tracking-[1px] text-slate-400">基础属性</h2>

            <div className={FROW_CLASS}>
              <label className={FLABEL_CLASS}>连通性</label>
              <select
                value={draft.logic.connectivity}
                onChange={(e) => {
                  const connectivity = e.target.value as TerrainConnectivity;
                  updateLogic({
                    connectivity,
                    ...(connectivity === 'FULL_BREAK' ? { is_stronghold: false, counter: 0 } : {}),
                  });
                }}
                className={FIELD_CLASS}
              >
                {CONNECTIVITY_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>

            <div className={FROW_CLASS}>
              <label className={FLABEL_CLASS}>据点性</label>
              <select
                value={draft.logic.is_stronghold ? 'true' : 'false'}
                disabled={draft.logic.connectivity === 'FULL_BREAK'}
                onChange={(e) => updateLogic({ is_stronghold: e.target.value === 'true' })}
                className={FIELD_CLASS}
              >
                {STRONGHOLD_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>

            <div className={FROW_CLASS}>
              <label className={FLABEL_CLASS}>反击次数</label>
              <input
                type="number"
                min={0}
                max={ASSET_COUNTER_MAX}
                step={1}
                value={draft.logic.counter}
                disabled={draft.logic.connectivity === 'FULL_BREAK'}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  updateLogic({
                    counter: Number.isInteger(n)
                      ? Math.max(0, Math.min(ASSET_COUNTER_MAX, n))
                      : 0,
                  });
                }}
                className={FIELD_CLASS}
              />
              <button
                type="button"
                disabled={draft.logic.connectivity === 'FULL_BREAK'}
                onClick={() => updateLogic({ counter: ASSET_COUNTER_MAX })}
                className={SMALL_BUTTON_CLASS}
                title="无限"
              >
                ∞
              </button>
            </div>

            <div className={FROW_CLASS}>
              <label className={FLABEL_CLASS}>进入失活</label>
              <select
                value={draft.logic.inactivity.enter ?? ''}
                onChange={(e) => setInactivity('enter', e.target.value)}
                className={FIELD_CLASS}
              >
                {INACTIVITY_OPTIONS.map((o) => (
                  <option key={o.value || 'none'} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>

            <div className={FROW_CLASS}>
              <label className={FLABEL_CLASS}>接触失活</label>
              <select
                value={draft.logic.inactivity.contact ?? ''}
                onChange={(e) => setInactivity('contact', e.target.value)}
                className={FIELD_CLASS}
              >
                {INACTIVITY_OPTIONS.map((o) => (
                  <option key={o.value || 'none'} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>

            <div className={FROW_CLASS}>
              <label
                className={FLABEL_CLASS}
                title="判断进入/接触失活时，把本格当作该基础地形（仅出发地形角色）"
              >
                失活等同
              </label>
              <select
                value={draft.logic.like ?? ''}
                onChange={(e) => setLike(e.target.value)}
                className={FIELD_CLASS}
                title="仅影响本格作为出发地形时的失活判定；目标为任意时仍会触发"
              >
                {LIKE_OPTIONS.map((o) => (
                  <option key={o.value || 'none'} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>

            <div className={FROW_CLASS}>
              <label className={FLABEL_CLASS}>移动关系</label>
              <span className="min-w-0 flex-1 truncate text-[13px] text-slate-200">{neighborSummary}</span>
              <button
                type="button"
                onClick={() => setActiveTool('neighbor')}
                className={SMALL_BUTTON_CLASS}
                hidden={readOnly}
              >
                编辑
              </button>
            </div>

            <div className={FROW_CLASS}>
              <label className={FLABEL_CLASS}>贴图缺失时显示为</label>
              <input
                type="color"
                value={draft.logic.style.color}
                onChange={(e) =>
                  updateLogic({ style: { ...draft.logic.style, color: e.target.value } })
                }
                className="h-6 w-12 flex-none cursor-pointer rounded border border-slate-700 bg-[#1b1e26]"
              />
            </div>
          </section>
          </fieldset>
        </aside>
      </div>
    </div>
  );
}
