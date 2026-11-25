// 地形编辑器：信息/基础属性 + 邻接盘 + 触发规则 + 样张/发布检查。
// 保存即新增版本；发布只发布当前版本；地形 ID 在发布后锁定。
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  ASSET_COUNTER_MAX,
  ASSET_SCHEMA_VERSION,
  ASSET_TAG_COUNT_MAX,
  ASSET_TAG_MAX,
  TERRAIN,
  TERRAIN_RULES_V4_VERSION,
  axialOffsetDistance,
  isValidTerrainAssetId,
  isValidTerrainAssetIdSuffix,
  normalizeTerrainLogic,
  sortReachOffsets,
  standardReachOffsets,
  validateTerrainDraft,
  validateTerrainRulesV4,
} from '@dl/shared';
import type {
  AssetDetail,
  BuiltinTerrainKind,
  TerrainAxialOffset,
  TerrainConnectivity,
  TerrainInactivityKind,
  TerrainLogic,
} from '@dl/shared';
import {
  createTerrainAsset,
  createTerrainVersion,
  getAsset,
  getAssetVersion,
  publishAsset,
  renameTerrainAsset,
} from '../api/assets';
import { HexCropEditor } from '../components/HexCropEditor';
import {
  RelativeHexBoard,
  type RelativeHover,
  type RelativeOffset,
} from '../components/relative-hex/RelativeHexBoard';
import { useAuth } from '../stores/auth';
import { TerrainTriggerEditorHost } from '../editor/trigger/editor/hosts/TerrainTriggerEditorHost';
import { Icon, IconSprite } from '../editor/trigger/macro-editor/Icon';
import { terrainImgUrl } from '../lib/terrain';
import '../editor/trigger/macro-editor/macro-editor.css';
import './terrain-editor.css';

type ToolTab = 'neighbor' | 'rules';
type Side = 'in' | 'out';
type TextureTarget = 'texture' | 'preview';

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

interface TokenMenuState {
  field: 'enter' | 'contact' | 'like';
  left: number;
  top: number;
}

const BASE_OPTIONS: Array<{
  value: BuiltinTerrainKind;
  label: string;
  code: number;
  desc: string;
}> = [
  { value: 'plain', label: '平原', code: TERRAIN.PLAIN, desc: '基础地形' },
  { value: 'city', label: '据点', code: TERRAIN.CITY, desc: '基础地形' },
  { value: 'ocean', label: '海洋', code: TERRAIN.OCEAN, desc: '基础地形' },
  { value: 'mountain', label: '山地', code: TERRAIN.MOUNTAIN, desc: '基础地形' },
  { value: 'void', label: '虚空', code: TERRAIN.VOID, desc: '基础地形' },
];

const CONNECTIVITY_OPTIONS: Array<{
  value: TerrainConnectivity;
  label: string;
  sub: string;
}> = [
  { value: 'NORMAL', label: '普通', sub: '可通可断' },
  { value: 'HALF', label: '半断', sub: '始终断电' },
  { value: 'FULL_LINK', label: '全通', sub: '始终通电' },
  { value: 'FULL_BREAK', label: '全断', sub: '不可进入' },
];

function randomSuffix(): string {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  for (let i = 0; i < 8; i += 1) out += chars[Math.floor(Math.random() * chars.length)];
  return out;
}

function defaultLogic(): TerrainLogic {
  return {
    schema_version: ASSET_SCHEMA_VERSION,
    connectivity: 'NORMAL',
    is_stronghold: false,
    counter: 1,
    inactivity: { enter: 'ocean', contact: null },
    like: 'plain',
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

function baseLabel(value: TerrainInactivityKind | null): string {
  if (value === null) return '无';
  if (value === 'any') return '任意';
  return BASE_OPTIONS.find((entry) => entry.value === value)?.label ?? String(value);
}

function clampCounter(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(ASSET_COUNTER_MAX, Math.trunc(value)));
}

function offsetText(offset: RelativeOffset): string {
  const q = offset.dq > 0 ? `+${offset.dq}` : String(offset.dq);
  const r = offset.dr > 0 ? `+${offset.dr}` : String(offset.dr);
  return `Δ${q}, ${r}`;
}

function ringOffsets(distance: number): TerrainAxialOffset[] {
  const out: TerrainAxialOffset[] = [];
  for (let dq = -6; dq <= 6; dq += 1) {
    for (let dr = -6; dr <= 6; dr += 1) {
      if (axialOffsetDistance({ dq, dr }) === distance) out.push({ dq, dr });
    }
  }
  return out;
}

function offsetKey(offset: TerrainAxialOffset): string {
  return `${offset.dq},${offset.dr}`;
}

function sameOffset(a: TerrainAxialOffset, b: RelativeOffset): boolean {
  return a.dq === b.dq && a.dr === b.dr;
}

/* ============================================================
   Small visuals
   ============================================================ */
function ConnDiagram({ kind }: { kind: TerrainConnectivity }) {
  if (kind === 'HALF') {
    return (
      <svg className="diagram" viewBox="0 0 32 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
        <circle cx="5" cy="12" r="2.4" />
        <circle cx="27" cy="12" r="2.4" />
        <path d="M8 12h6M18 12h6" />
        <path d="M14 9v6M18 9v6" />
      </svg>
    );
  }
  if (kind === 'FULL_LINK') {
    return (
      <svg className="diagram" viewBox="0 0 32 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
        <circle cx="5" cy="12" r="2.4" />
        <circle cx="27" cy="12" r="2.4" />
        <path d="M8 12h16" />
      </svg>
    );
  }
  if (kind === 'FULL_BREAK') {
    return (
      <svg className="diagram" viewBox="0 0 32 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
        <circle cx="5" cy="12" r="2.4" />
        <circle cx="27" cy="12" r="2.4" />
        <path d="M8 12h6M18 12h6" />
        <path d="M13 8l6 8M19 8l-6 8" />
      </svg>
    );
  }
  return (
    <svg className="diagram" viewBox="0 0 32 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
      <circle cx="5" cy="12" r="2.4" />
      <circle cx="27" cy="12" r="2.4" />
      <path d="M8 12h5M19 12h5" />
      <path d="M14 8l4 8" />
    </svg>
  );
}

function Swatch({ kind }: { kind: string }) {
  if (kind === 'none') return <span className="tre-swatch" data-kind="none" />;
  if (kind === 'any') {
    return (
      <span className="tre-swatch" data-kind="any">
        <Icon name="any" size={10} />
      </span>
    );
  }
  if (kind === 'void') return <span className="tre-swatch" data-kind="void" />;
  const base = BASE_OPTIONS.find((entry) => entry.value === kind);
  const url = base ? terrainImgUrl(base.code) : null;
  return (
    <span
      className="tre-swatch"
      data-kind={kind}
      style={url ? { backgroundImage: `url("${url}")` } : undefined}
    />
  );
}

function specHexPoints(cx: number, cy: number, radius: number): string {
  const points: string[] = [];
  for (let i = 0; i < 6; i += 1) {
    const angle = -Math.PI / 2 + (i * Math.PI) / 3;
    points.push(
      `${(cx + radius * Math.cos(angle)).toFixed(2)},${(cy + radius * Math.sin(angle)).toFixed(2)}`,
    );
  }
  return points.join(' ');
}

function TerrainSpecimen({
  texture,
  color,
  transparent,
  label,
}: {
  texture: string | null;
  color: string;
  transparent: boolean;
  label: string;
}) {
  const R = 40;
  const SQRT3 = Math.sqrt(3);
  const cells = [
    { q: -1, r: -1, kind: 'plain' as const },
    { q: 0, r: -1, kind: 'ocean' as const },
    { q: 1, r: -1, kind: 'mountain' as const },
    { q: -1, r: 0, kind: 'city' as const },
    { q: 0, r: 0, kind: 'custom' as const },
    { q: 1, r: 0, kind: 'void' as const },
    { q: -1, r: 1, kind: 'plain' as const },
    { q: 0, r: 1, kind: 'mountain' as const },
    { q: 1, r: 1, kind: 'ocean' as const },
  ];
  const clipId = 'tre-specimen-clip';
  return (
    <svg
      className="tre-specimen"
      viewBox="-155 -128 310 256"
      role="img"
      aria-label={`${label} 在基础地形棋盘中的样张`}
    >
      <defs>
        <clipPath id={clipId}>
          <polygon points={specHexPoints(0, 0, R - 1)} />
        </clipPath>
      </defs>
      {cells.map((cell) => {
        const x = R * SQRT3 * (cell.q + cell.r / 2);
        const y = R * 1.5 * cell.r;
        const isCenter = cell.q === 0 && cell.r === 0;
        const base = cell.kind === 'custom' ? null : BASE_OPTIONS.find((entry) => entry.value === cell.kind);
        const href = cell.kind === 'custom' ? texture : base ? terrainImgUrl(base.code) : null;
        return (
          <g key={`${cell.q},${cell.r}`} transform={`translate(${x} ${y})`}>
            {cell.kind === 'void' ? (
              <polygon
                points={specHexPoints(0, 0, R - 1)}
                fill="rgba(255,255,255,.025)"
                stroke="rgba(255,255,255,.12)"
                strokeDasharray="3 4"
              />
            ) : href ? (
              <image
                href={href}
                x={-R * 0.96}
                y={-R * 1.08}
                width={R * 1.92}
                height={R * 2.16}
                preserveAspectRatio="xMidYMid slice"
                clipPath={`url(#${clipId})`}
              />
            ) : (
              <polygon
                points={specHexPoints(0, 0, R - 1)}
                fill={transparent ? 'rgba(255,255,255,.025)' : color}
              />
            )}
            <polygon
              points={specHexPoints(0, 0, R - 1)}
              fill="none"
              stroke={isCenter ? 'var(--accent)' : 'rgba(255,255,255,.13)'}
              strokeWidth={isCenter ? 2 : 1}
            />
          </g>
        );
      })}
    </svg>
  );
}

/* ============================================================
   Page
   ============================================================ */
export default function TerrainEditor({ readOnly = false }: { readOnly?: boolean }) {
  const { id: assetId } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const fromModes = searchParams.get('from') === 'modes';
  const fromMapEditor = searchParams.get('from') === 'mapeditor';
  const versionParam = Number(searchParams.get('version'));
  const pinnedVersion = Number.isInteger(versionParam) && versionParam > 0 ? versionParam : null;
  const user = useAuth((s) => s.user);

  const [draft, setDraft] = useState<Draft>(defaultDraft);
  const [savedAsset, setSavedAsset] = useState<AssetDetail | null>(null);
  const [idSuffix, setIdSuffix] = useState(randomSuffix);
  const [dirty, setDirty] = useState(false);
  const [activeTab, setActiveTab] = useState<ToolTab>('neighbor');
  const [activeSides, setActiveSides] = useState<Side[]>(['in', 'out']);
  const [hover, setHover] = useState<RelativeHover | null>(null);
  const [showCoords, setShowCoords] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [specimenBg, setSpecimenBg] = useState<'grid' | 'dark' | 'light'>('grid');
  const [textureTarget, setTextureTarget] = useState<TextureTarget | null>(null);
  const [tokenMenu, setTokenMenu] = useState<TokenMenuState | null>(null);
  const [tagText, setTagText] = useState('');
  const [tagError, setTagError] = useState('');
  const [loading, setLoading] = useState(!!assetId);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);

  const formDisabled = readOnly || pinnedVersion !== null;
  const logicalVersion = savedAsset?.version ?? 1;
  const latestPublished = savedAsset?.latestPublishedVersion ?? null;
  const hasPublished = !!savedAsset?.hasPublished;
  const legacyId = !!savedAsset && !savedAsset.id.startsWith('terrain_');
  const lockedId = formDisabled || hasPublished;
  const fullId =
    savedAsset && legacyId && hasPublished ? savedAsset.id : `terrain_${idSuffix}`;
  const idOk = savedAsset && legacyId && hasPublished ? true : isValidTerrainAssetId(fullId);

  useEffect(() => {
    let alive = true;
    setError('');
    setNotice('');
    if (!assetId) {
      setDraft(defaultDraft());
      setSavedAsset(null);
      setIdSuffix(randomSuffix());
      setDirty(false);
      setLoading(false);
      setLoadError('');
      return () => { alive = false; };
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
        setIdSuffix(detail.id.startsWith('terrain_') ? detail.id.slice('terrain_'.length) : detail.id);
        setTagText('');
        setDirty(false);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (!alive) return;
        setLoadError(err instanceof Error ? err.message : '素材加载失败');
        setLoading(false);
      });
    return () => { alive = false; };
  }, [assetId, pinnedVersion]);

  useEffect(() => {
    if (!dirty) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirty]);

  useEffect(() => {
    if (!textureTarget) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setTextureTarget(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [textureTarget]);

  useEffect(() => {
    if (!tokenMenu) return;
    const close = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('.tre-popmenu') || target?.closest('[data-token-trigger]')) return;
      setTokenMenu(null);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setTokenMenu(null);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', key);
    };
  }, [tokenMenu]);

  const updateDraft = (patch: Partial<Draft>) => {
    if (formDisabled) return;
    setDraft((current) => ({ ...current, ...patch }));
    setDirty(true);
  };

  const updateLogic = (patch: Partial<TerrainLogic>) => {
    if (formDisabled) return;
    setDraft((current) => ({ ...current, logic: { ...current.logic, ...patch } }));
    setDirty(true);
  };

  const applySaved = (detail: AssetDetail) => {
    setSavedAsset(detail);
    setDraft((current) => ({
      ...current,
      textureSrc: detail.iconUrl,
      previewSrc: detail.previewUrl,
      textureData: null,
      previewData: null,
      textureChanged: false,
      previewChanged: false,
    }));
    setDirty(false);
  };

  const status = useMemo(() => {
    const draftError = validateTerrainDraft({
      name: draft.name,
      tags: draft.tags,
      logic: draft.logic,
    });
    const ruleIssues = validateTerrainRulesV4(draft.logic.rules);
    const ruleErrors = ruleIssues.filter((issue) => issue.severity === 'error');
    const ruleWarnings = ruleIssues.filter((issue) => issue.severity !== 'error');
    const reachIn = draft.logic.reach_in.length;
    const reachOut = draft.logic.reach_out.length;
    const nameOk = draft.name.trim().length >= 1 && draft.name.trim().length <= 32;
    const textureOk = !!draft.textureSrc;
    const errors = new Set<string>();
    const warnings = new Set<string>();
    if (draftError) errors.add(draftError);
    if (!idOk) errors.add('地形 ID 需为 terrain_ 前缀且总长不超过 32');
    if (!nameOk && !draftError) errors.add('地形名需为 1..32 个字符');
    for (const issue of ruleErrors) errors.add(issue.message);
    if (reachIn === 0) warnings.add('入集合为空：其他地块无法进入本地形');
    if (reachOut === 0) warnings.add('出集合为空：本地形无法离开');
    for (const issue of ruleWarnings) warnings.add(issue.message);
    if (!textureOk) warnings.add('发布前需上传地形贴图');
    return {
      errors: Array.from(errors),
      warnings: Array.from(warnings),
      ruleErrors: ruleErrors.length,
      ruleWarnings: ruleWarnings.length,
      reachIn,
      reachOut,
      nameOk,
      textureOk,
    };
  }, [draft, idOk]);

  const canPublish =
    !!savedAsset &&
    !dirty &&
    !savedAsset.published &&
    status.errors.length === 0 &&
    status.textureOk;

  const issueClass = status.errors.length
    ? 'has-error'
    : status.warnings.length
      ? 'has-warn'
      : 'ok';
  const issueText = status.errors.length
    ? `${status.errors.length} 个错误`
    : status.warnings.length
      ? `${status.warnings.length} 个警告`
      : '校验通过';

  const onSave = async () => {
    if (formDisabled) return;
    const draftError = validateTerrainDraft({
      name: draft.name,
      tags: draft.tags,
      logic: draft.logic,
    });
    if (draftError) { setError(draftError); return; }
    if (!idOk) { setError('地形 ID 需为 terrain_ 前缀且总长不超过 32'); return; }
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
      if (!assetId) {
        const detail = await createTerrainAsset({ ...input, id: fullId });
        navigate(`/profile/assets/${detail.id}/edit${fromModes ? '?from=modes' : ''}`, { replace: true });
        return;
      }
      let targetId = savedAsset?.id ?? assetId;
      if (savedAsset && !hasPublished && fullId !== savedAsset.id) {
        const renamed = await renameTerrainAsset(savedAsset.id, fullId);
        setSavedAsset(renamed);
        setDraft((current) => ({
          ...current,
          textureSrc: renamed.iconUrl,
          previewSrc: renamed.previewUrl,
        }));
        targetId = renamed.id;
      }
      const detail = await createTerrainVersion(targetId, input);
      applySaved(detail);
      if (targetId !== assetId) {
        navigate(`/profile/assets/${targetId}/edit${fromModes ? '?from=modes' : ''}${fromMapEditor ? '?from=mapeditor' : ''}`, { replace: true });
      }
      setNotice(`已保存为 v${detail.version}（未发布）`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const onPublish = async () => {
    if (!savedAsset || formDisabled) return;
    if (!canPublish) {
      setError(
        status.errors[0]
          ?? (!status.textureOk ? '发布前请先上传地形贴图' : dirty ? '请先保存当前修改' : '当前版本不可发布'),
      );
      return;
    }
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

  const onCopyId = async () => {
    try {
      await navigator.clipboard.writeText(fullId);
      setNotice(`已复制 ${fullId}`);
    } catch {
      setNotice(`地形 ID：${fullId}`);
    }
  };

  const addTag = () => {
    const value = tagText.trim();
    if (!value) return;
    if (draft.tags.length >= ASSET_TAG_COUNT_MAX) { setTagError('最多 5 个标签'); return; }
    if (value.length > ASSET_TAG_MAX) { setTagError('每个标签最多 16 个字符'); return; }
    if (draft.tags.includes(value)) { setTagError('标签不能重复'); return; }
    setTagError('');
    setTagText('');
    updateDraft({ tags: [...draft.tags, value] });
  };

  const openTokenMenu = (event: React.MouseEvent<HTMLButtonElement>, field: TokenMenuState['field']) => {
    if (formDisabled) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const width = 296;
    const height = 250;
    const left = Math.min(Math.max(8, rect.left), window.innerWidth - width - 8);
    const top = rect.bottom + 6 + height > window.innerHeight ? Math.max(8, rect.top - height - 6) : rect.bottom + 6;
    setTokenMenu({ field, left, top });
  };

  const pickToken = (field: TokenMenuState['field'], value: TerrainInactivityKind | BuiltinTerrainKind | null) => {
    if (field === 'like') {
      updateLogic({ like: value as BuiltinTerrainKind | null });
    } else {
      updateLogic({
        inactivity: { ...draft.logic.inactivity, [field]: value as TerrainInactivityKind | null },
      });
    }
    setTokenMenu(null);
  };

  const setReach = (reach_in: TerrainAxialOffset[], reach_out: TerrainAxialOffset[]) => {
    updateLogic({ reach_in: sortReachOffsets(reach_in), reach_out: sortReachOffsets(reach_out) });
  };

  const toggleSide = (side: Side) => {
    if (activeSides.includes(side)) {
      if (activeSides.length === 1) return;
      setActiveSides(activeSides.filter((entry) => entry !== side));
    } else {
      setActiveSides([...activeSides, side]);
    }
  };

  const setActiveStandard = () => {
    const nextIn = activeSides.includes('in') ? standardReachOffsets() : draft.logic.reach_in;
    const nextOut = activeSides.includes('out') ? standardReachOffsets() : draft.logic.reach_out;
    setReach(nextIn, nextOut);
  };

  const toggleRing = (distance: number) => {
    const ring = ringOffsets(distance);
    const nextIn = activeSides.includes('in') ? toggleList(draft.logic.reach_in, ring) : draft.logic.reach_in;
    const nextOut = activeSides.includes('out') ? toggleList(draft.logic.reach_out, ring) : draft.logic.reach_out;
    setReach(nextIn, nextOut);
  };

  const toggleList = (list: TerrainAxialOffset[], ring: TerrainAxialOffset[]): TerrainAxialOffset[] => {
    const keys = new Set(list.map(offsetKey));
    const all = ring.every((offset) => keys.has(offsetKey(offset)));
    if (all) return list.filter((offset) => !ring.some((entry) => sameOffset(offset, entry)));
    const next = [...list];
    for (const offset of ring) {
      if (!next.some((entry) => sameOffset(entry, offset))) next.push(offset);
    }
    return next;
  };

  const clearActive = () => {
    const nextIn = activeSides.includes('in') ? [] : draft.logic.reach_in;
    const nextOut = activeSides.includes('out') ? [] : draft.logic.reach_out;
    setReach(nextIn, nextOut);
  };

  const invertActive = () => {
    const all: TerrainAxialOffset[] = [];
    for (let dq = -6; dq <= 6; dq += 1) {
      for (let dr = -6; dr <= 6; dr += 1) {
        if (axialOffsetDistance({ dq, dr }) <= 6 && !(dq === 0 && dr === 0)) all.push({ dq, dr });
      }
    }
    const invert = (list: TerrainAxialOffset[]) => {
      const keys = new Set(list.map(offsetKey));
      return all.filter((offset) => !keys.has(offsetKey(offset)));
    };
    setReach(
      activeSides.includes('in') ? invert(draft.logic.reach_in) : draft.logic.reach_in,
      activeSides.includes('out') ? invert(draft.logic.reach_out) : draft.logic.reach_out,
    );
  };

  const removeOffset = (side: Side, offset: TerrainAxialOffset) => {
    setReach(
      side === 'in' ? draft.logic.reach_in.filter((entry) => !sameOffset(entry, offset)) : draft.logic.reach_in,
      side === 'out' ? draft.logic.reach_out.filter((entry) => !sameOffset(entry, offset)) : draft.logic.reach_out,
    );
  };

  const copyInToOut = () => setReach(draft.logic.reach_in, draft.logic.reach_in);

  const name = draft.name.trim() || '未命名';
  const author = savedAsset?.author ?? user?.username ?? '—';
  const versionText = formDisabled
    ? `只读 v${savedAsset?.version ?? pinnedVersion ?? 1}`
    : !savedAsset
      ? '未保存'
      : savedAsset.published
        ? `已发布 v${savedAsset.version}`
        : `v${savedAsset.version} 草稿`;
  const bothCount = draft.logic.reach_in.filter((entry) =>
    draft.logic.reach_out.some((other) => other.dq === entry.dq && other.dr === entry.dr),
  ).length;
  const maxDist = Math.max(
    0,
    ...[...draft.logic.reach_in, ...draft.logic.reach_out].map((entry) => axialOffsetDistance(entry)),
  );
  const tokenOptions: Array<{ value: TerrainInactivityKind | null; label: string; desc: string }> = [
    { value: null, label: '无', desc: '不触发' },
    { value: 'any', label: '任意', desc: '不限出发地形' },
    ...BASE_OPTIONS.map((entry) => ({ value: entry.value, label: entry.label, desc: entry.desc })),
  ];
  const likeOptions = tokenOptions.filter((entry) => entry.value !== 'any');

  if (loading) {
    return (
      <div className="tre-app mxe-app" style={{ display: 'grid', placeItems: 'center', color: 'var(--muted)' }}>
        加载素材…
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="tre-app mxe-app" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12 }}>
        <p style={{ color: 'var(--danger)' }}>{loadError}</p>
        <Link to="/profile/assets" className="btn">← 返回素材库</Link>
      </div>
    );
  }

  return (
    <div className="mxe-app tre-app">
      <IconSprite />
      <header className="top">
        <button
          type="button"
          className="icon-btn"
          aria-label="返回素材库"
          title="返回"
          onClick={() => {
            if (readOnly && fromMapEditor) navigate('/mapeditor');
            else if (fromModes) navigate('/modes');
            else navigate('/profile/assets');
          }}
        >
          <Icon name="back" size={16} />
        </button>
        <div className="brand">
          <span className="brand-mark" aria-hidden="true"><Icon name="hex" size={15} /></span>
          <span className="brand-name">数字领主</span>
        </div>
        <span className="top-sep" aria-hidden="true" />
        <div className="crumbs" aria-label="当前位置">
          <span>素材库</span><span className="sep">/</span><span>地形</span><span className="sep">/</span>
          <strong>{name}</strong>
        </div>
        <button
          type="button"
          className="tre-terrain-switch"
          title="切换地形（素材库）"
          onClick={() => navigate('/profile/assets')}
        >
          <span className="tre-terrain-pill"><Icon name="hex" size={10} />地形</span>
          <span className="ms-name">{name}</span>
          <span className="chev"><Icon name="chev" size={13} /></span>
        </button>
        <span className="spacer" />
        <div className={`save-state${dirty ? ' dirty' : ''}`}>
          <span className="dot" aria-hidden="true" />
          {formDisabled ? '只读' : saving ? '保存中…' : dirty ? '有未保存修改' : '已保存'}
        </div>
        <span className="tre-version-chip" data-state={savedAsset?.published ? 'published' : 'draft'}>
          <span className="dot" aria-hidden="true" />{versionText}
        </span>
        <button
          type="button"
          className={`issue-pill ${issueClass}`}
          title={[...status.errors, ...status.warnings].join('\n') || '校验通过'}
          onClick={() => {
            if (status.errors.length) {
              if (!status.textureOk) setTextureTarget('texture');
              else if (!status.nameOk) document.getElementById('tre-name')?.focus();
              else if (!idOk) document.getElementById('tre-id-suffix')?.focus();
              else setActiveTab('rules');
              return;
            }
            if (status.warnings.length) {
              setActiveTab('neighbor');
              return;
            }
            setNotice('校验通过：可以发布');
          }}
        >
          <Icon name={status.errors.length || status.warnings.length ? 'warn' : 'check'} size={13} />
          <span className="lbl">{issueText}</span>
        </button>
        <button
          type="button"
          className="icon-btn tre-inspector-toggle"
          aria-label="检查与样张"
          title="检查与样张"
          onClick={() => {
            if (window.innerWidth <= 880) {
              document.querySelector('.tre-right')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
              return;
            }
            setInspectorOpen((open) => !open);
          }}
        >
          <Icon name="panel" size={15} />
        </button>
        {!formDisabled && (
          <button type="button" className="btn" disabled={saving} onClick={() => void onSave()}>
            <Icon name="save" size={13} /><span className="lbl">保存版本</span>
          </button>
        )}
        {!formDisabled && (
          <button
            type="button"
            className="btn primary"
            disabled={saving || !canPublish}
            title={canPublish ? '发布当前版本' : status.errors[0] ?? '请先保存并上传贴图'}
            onClick={() => void onPublish()}
          >
            <Icon name="up" size={13} /><span className="lbl">{savedAsset?.published ? '已发布' : '发布'}</span>
          </button>
        )}
      </header>

      {error || notice ? (
        <div className={`tre-message${error ? ' error' : ''}`} role={error ? 'alert' : 'status'}>
          {error || notice}
        </div>
      ) : null}
      {formDisabled ? (
        <div className="tre-banner">
          <Icon name="eye" size={13} />
          当前为只读版本，不能修改；返回编辑最新版后可继续。
        </div>
      ) : null}

      <div className={`tre-work${activeTab === 'rules' ? ' rules-mode' : ''}${inspectorOpen ? ' inspector-open' : ''}`}>
        <aside className="panel tre-info" aria-label="地形信息与基础属性">
          <div className="panel-head">
            <span className="panel-title"><span className="cn">地形信息</span></span>
            <span className="panel-count">{savedAsset ? `v${logicalVersion}` : '—'}</span>
            <span className="spacer" />
            <button type="button" className="icon-btn" title="版本历史" aria-label="版本历史" onClick={() => setNotice('版本历史暂未展开')}>
              <Icon name="book" size={14} />
            </button>
          </div>
          <div className="panel-scroll">
            <section className="sec">
              <div className="tre-identity">
                <div className="tre-hex-thumb" title="当前贴图预览">
                  <div
                    className="hex-img"
                    style={
                      draft.textureSrc
                        ? { backgroundImage: `url("${draft.textureSrc}")` }
                        : {
                            backgroundImage: 'none',
                            backgroundColor: draft.logic.style.transparent ? 'transparent' : draft.logic.style.color,
                          }
                    }
                  />
                  <svg className="hex-ring" viewBox="0 0 100 115" aria-hidden="true">
                    <polygon points="50,2 96,28 96,87 50,113 4,87 4,28" fill="none" stroke="rgba(255,255,255,.16)" strokeWidth="1.2" />
                  </svg>
                </div>
                <div className="tre-identity-main">
                  <div className="field">
                    <label htmlFor="tre-name">地形名</label>
                    <input
                      id="tre-name"
                      className="inp"
                      maxLength={32}
                      value={draft.name}
                      disabled={formDisabled}
                      placeholder="例如：沼泽"
                      onChange={(event) => updateDraft({ name: event.target.value })}
                    />
                  </div>
                </div>
              </div>
              <div className="tre-meta">
                <div className="tre-meta-row">
                  <span className="k">ID</span>
                  {legacyId && hasPublished ? (
                    <div className="tre-id-group">
                      <span className="tre-id-prefix">ID</span>
                      <input className="tre-id-suffix" readOnly value={savedAsset?.id ?? ''} aria-label="历史地形 ID" />
                      <span className="tre-lock" title="发布后不可修改"><Icon name="lock" size={11} /></span>
                    </div>
                  ) : (
                    <div className="tre-id-group">
                      <span className="tre-id-prefix">terrain_</span>
                      <input
                        id="tre-id-suffix"
                        className={`tre-id-suffix${idOk ? '' : ' err'}`}
                        maxLength={24}
                        value={idSuffix}
                        disabled={lockedId}
                        spellCheck={false}
                        aria-label="地形 ID 后缀"
                        onChange={(event) => {
                          const next = event.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 24);
                          setIdSuffix(next);
                          setDirty(true);
                        }}
                      />
                      <button type="button" className="tre-id-copy" title="复制地形 ID" aria-label="复制地形 ID" onClick={() => void onCopyId()}>
                        <Icon name="copy" size={12} />
                      </button>
                      <span className="tre-lock" title={lockedId ? '发布后不可修改' : '发布后锁定'}><Icon name="lock" size={11} /></span>
                    </div>
                  )}
                </div>
                <div className="tre-meta-row">
                  <span className="k">作者</span>
                  <span className="tre-avatar" aria-hidden="true">{Array.from(author)[0] ?? '—'}</span>
                  <span className="v">{author}</span>
                  <span className="tre-lock" title="跟随账号，不可手动修改"><Icon name="lock" size={10} /></span>
                </div>
              </div>
              <div className={`tre-id-hint${!idOk ? ' err' : ''}`}>
                {legacyId && hasPublished
                  ? '历史素材 ID · 已发布不可修改'
                  : lockedId
                    ? '地形 ID 已锁定 · 发布后不可修改'
                    : legacyId
                      ? '保存后将迁移为 terrain_ 前缀 · 发布后不可修改'
                      : isValidTerrainAssetIdSuffix(idSuffix)
                        ? '固定前缀 terrain_ · 1–24 位小写字母/数字/下划线/连字符 · 总长 ≤32 · 发布后不可修改'
                        : '后缀需为 1–24 位小写字母、数字、下划线或连字符'}
              </div>
              <div className="field" style={{ marginTop: 10 }}>
                <span className="field-label">标签<span className="field-hint" style={{ marginLeft: 'auto' }}>最多 5 个</span></span>
                <div className="tagline">
                  {draft.tags.map((tag, index) => (
                    <span className="tag" key={tag}>
                      {tag}
                      <button type="button" aria-label={`移除标签 ${tag}`} disabled={formDisabled} onClick={() => updateDraft({ tags: draft.tags.filter((_, i) => i !== index) })}>
                        <Icon name="close" size={10} />
                      </button>
                    </span>
                  ))}
                </div>
                <div className="field-row">
                  <input
                    className="tag-add"
                    value={tagText}
                    maxLength={16}
                    disabled={formDisabled}
                    placeholder="添加标签"
                    aria-label="添加标签"
                    onChange={(event) => { setTagText(event.target.value); setTagError(''); }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') { event.preventDefault(); addTag(); }
                    }}
                  />
                  <button type="button" className="tre-mini" title="添加标签" disabled={formDisabled} onClick={addTag}>
                    <Icon name="plus" size={12} />
                  </button>
                  {tagError ? <span className="field-hint" style={{ color: 'var(--danger)' }}>{tagError}</span> : null}
                </div>
              </div>
            </section>

            <section className="sec">
              <div className="sec-head"><span className="cn">基础属性</span><span className="line" /><span className="panel-count">6 项</span></div>
              <div className="tre-conn-grid" role="group" aria-label="连通性">
                {CONNECTIVITY_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    className="tre-conn"
                    data-conn={option.value}
                    aria-pressed={draft.logic.connectivity === option.value}
                    disabled={formDisabled}
                    onClick={() => {
                      const patch: Partial<TerrainLogic> = { connectivity: option.value };
                      if (option.value === 'FULL_BREAK') {
                        patch.is_stronghold = false;
                        patch.counter = 0;
                      }
                      updateLogic(patch);
                    }}
                  >
                    <ConnDiagram kind={option.value} />
                    <span>
                      <span className="tre-conn-name">{option.label}</span>
                      <span className="tre-conn-sub">{option.sub}</span>
                    </span>
                    <span className="check"><Icon name="check" size={12} /></span>
                  </button>
                ))}
              </div>
              <div className="tre-attr-row">
                <span className="tre-attr-label">据点性</span>
                <button
                  type="button"
                  className="tre-switch"
                  role="switch"
                  aria-checked={draft.logic.is_stronghold}
                  aria-label="据点性"
                  disabled={formDisabled || draft.logic.connectivity === 'FULL_BREAK'}
                  onClick={() => updateLogic({ is_stronghold: !draft.logic.is_stronghold })}
                />
              </div>
              <div className="tre-attr-row">
                <span className="tre-attr-label">反击次数</span>
                <div className="tre-counter">
                  <button type="button" className="tre-mini" disabled={formDisabled || draft.logic.connectivity === 'FULL_BREAK'} onClick={() => updateLogic({ counter: clampCounter(draft.logic.counter - 1) })}>−</button>
                  <input
                    className="inp"
                    value={draft.logic.counter >= ASSET_COUNTER_MAX ? '∞' : String(draft.logic.counter)}
                    disabled={formDisabled || draft.logic.connectivity === 'FULL_BREAK'}
                    inputMode="numeric"
                    aria-label="反击次数"
                    onChange={(event) => {
                      const raw = event.target.value.replace(/[^\d]/g, '');
                      updateLogic({ counter: clampCounter(raw === '' ? 0 : Number(raw)) });
                    }}
                  />
                  <button type="button" className="tre-mini" disabled={formDisabled || draft.logic.connectivity === 'FULL_BREAK'} onClick={() => updateLogic({ counter: clampCounter(draft.logic.counter + 1) })}>+</button>
                  <button
                    type="button"
                    className="tre-inf-btn"
                    aria-pressed={draft.logic.counter >= ASSET_COUNTER_MAX}
                    disabled={formDisabled || draft.logic.connectivity === 'FULL_BREAK'}
                    title="无限反击"
                    onClick={() => updateLogic({ counter: draft.logic.counter >= ASSET_COUNTER_MAX ? 1 : ASSET_COUNTER_MAX })}
                  >∞</button>
                </div>
              </div>
              <div className={`tre-attr-note${draft.logic.connectivity === 'FULL_BREAK' ? ' warn' : ''}`}>
                {CONNECTIVITY_OPTIONS.find((option) => option.value === draft.logic.connectivity)?.label}地形：
                {CONNECTIVITY_OPTIONS.find((option) => option.value === draft.logic.connectivity)?.sub}；
                {draft.logic.connectivity === 'FULL_BREAK'
                  ? '据点性与反击次数固定为关闭 / 0。'
                  : `${draft.logic.is_stronghold ? '据点' : '非据点'}；反击 ${draft.logic.counter >= ASSET_COUNTER_MAX ? '∞' : draft.logic.counter}。`}
              </div>

              <div className="sec-head" style={{ marginTop: 12 }}><span className="cn">失活</span><span className="line" /></div>
              {(['enter', 'contact', 'like'] as const).map((field) => (
                <div className="tre-act-row" key={field}>
                  <span className="tre-act-label">{field === 'enter' ? '进入失活' : field === 'contact' ? '接触失活' : '失活视同'}</span>
                  <button
                    type="button"
                    className="tre-token-btn"
                    data-token-trigger
                    disabled={formDisabled}
                    aria-haspopup="listbox"
                    onClick={(event) => openTokenMenu(event, field)}
                  >
                    <Swatch kind={field === 'like' ? (draft.logic.like ?? 'none') : (draft.logic.inactivity[field] ?? 'none')} />
                    <span className="lbl">{field === 'like' ? baseLabel(draft.logic.like) : baseLabel(draft.logic.inactivity[field])}</span>
                    <span className="chev"><Icon name="chev" size={12} /></span>
                  </button>
                </div>
              ))}
              <div className="tre-act-note">
                <div className="tre-act-diagram" aria-hidden="true">
                  <span className="tre-act-node">邻格</span><span className="tre-act-arrow">→</span>
                  <span className="tre-act-node self">本格</span><span className="tre-act-arrow">进入</span>
                  <span style={{ color: 'var(--dim)' }}>·</span>
                  <span className="tre-act-node self">本格</span><span className="tre-act-arrow">→</span>
                  <span className="tre-act-node">邻格</span><span className="tre-act-arrow">接触</span>
                </div>
                <div className="tre-act-line">
                  <span className="k">进入</span>
                  <span>
                    {draft.logic.inactivity.enter == null
                      ? '关闭：不触发进入失活。'
                      : draft.logic.inactivity.enter === 'any'
                        ? '任意地形出发进入本格 → 失去移动力。'
                        : <>从 <Swatch kind={draft.logic.inactivity.enter} /> <b>{baseLabel(draft.logic.inactivity.enter)}</b> 出发进入本格 → 失去移动力。</>}
                  </span>
                </div>
                <div className="tre-act-line">
                  <span className="k">接触</span>
                  <span>
                    {draft.logic.inactivity.contact == null
                      ? '关闭：不触发接触失活。'
                      : draft.logic.inactivity.contact === 'any'
                        ? '本格有非友军时，移动到本格邻格 → 失去移动力。'
                        : <>从 <Swatch kind={draft.logic.inactivity.contact} /> <b>{baseLabel(draft.logic.inactivity.contact)}</b> 出发的兵，移动到本格邻格且本格有非友军 → 失去移动力。</>}
                  </span>
                </div>
                <div className="tre-act-line">
                  <span className="k">视同</span>
                  <span>
                    {draft.logic.like == null
                      ? '无：本格只按自定义地形身份判定。'
                      : <>本格作为<b>出发格或到达格</b>时，按 <Swatch kind={draft.logic.like} /> <b>{baseLabel(draft.logic.like)}</b> 参与失活判定。</>}
                  </span>
                </div>
              </div>

              <div className="tre-attr-row" style={{ marginTop: 10 }}>
                <span className="tre-attr-label">移动关系</span>
                <span className="tre-move-summary">
                  <span className="num">{draft.logic.reach_in.length}</span><span className="cap">入</span>
                  <span style={{ color: 'var(--dim)' }}>·</span>
                  <span className="num">{draft.logic.reach_out.length}</span><span className="cap">出</span>
                  <span style={{ color: 'var(--dim)' }}>·</span>
                  <span className="num">{maxDist}</span><span className="cap">最远</span>
                </span>
                <button type="button" className="btn sm" onClick={() => setActiveTab('neighbor')}>编辑</button>
              </div>
            </section>

            <section className="sec">
              <div className="sec-head"><span className="cn">版本</span><span className="line" /></div>
              <div className="tre-version-line"><span>当前草稿</span><b>{savedAsset ? `v${savedAsset.version}` : '—'}</b></div>
              <div className="tre-version-line"><span>线上版本</span><b>{latestPublished ? `v${latestPublished}` : '无'}</b></div>
              <button type="button" className="btn sm ghost" onClick={() => setNotice('版本历史暂未展开')}>
                <Icon name="book" size={12} />查看版本历史
              </button>
            </section>
          </div>
        </aside>

        <main className="tre-center" aria-label="邻接关系与地形规则">
          <div className="tre-center-head" role="tablist" aria-label="编辑视图">
            <button
              type="button"
              className="tre-tab"
              role="tab"
              aria-selected={activeTab === 'neighbor'}
              onClick={() => { setActiveTab('neighbor'); setInspectorOpen(false); }}
            >
              邻接关系
            </button>
            <button
              type="button"
              className="tre-tab"
              role="tab"
              aria-selected={activeTab === 'rules'}
              onClick={() => setActiveTab('rules')}
            >
              触发规则 <span className="count">{draft.logic.rules.length}</span>
            </button>
            <span className="tre-tab-spacer" />
            <span className="hint">半径 6 · 尖顶六边形</span>
          </div>

          {activeTab === 'neighbor' ? (
            <section className="tre-neighbor" role="tabpanel">
              <div className="tre-toolbar">
                <div className="tre-toolbar-row">
                  <button type="button" className="tre-side-toggle" data-side="in" aria-pressed={activeSides.includes('in')} onClick={() => toggleSide('in')}>
                    <span className="sw" />入 <span className="n">{draft.logic.reach_in.length}</span>
                  </button>
                  <button type="button" className="tre-side-toggle" data-side="out" aria-pressed={activeSides.includes('out')} onClick={() => toggleSide('out')}>
                    <span className="sw" />出 <span className="n">{draft.logic.reach_out.length}</span>
                  </button>
                  <span className="tre-tool-sep" />
                  <span className="hint">同时 {bothCount}</span>
                  <span className="spacer" />
                  <button type="button" className="tre-chip-btn" aria-pressed={showCoords} onClick={() => setShowCoords((value) => !value)}>
                    <Icon name="ruler" size={12} />坐标
                  </button>
                </div>
                <div className="tre-toolbar-row">
                  <button type="button" className="tre-chip-btn" disabled={formDisabled} onClick={setActiveStandard}>
                    <Icon name="hex" size={12} />标准六邻
                  </button>
                  <span className="tre-chip-btn" style={{ cursor: 'default', gap: 6 }}>
                    整环
                    <span className="tre-ring-btns" role="group" aria-label="按环选择">
                      {[1, 2, 3, 4, 5, 6].map((distance) => (
                        <button key={distance} type="button" className="rb" disabled={formDisabled} onClick={() => toggleRing(distance)}>{distance}</button>
                      ))}
                    </span>
                  </span>
                  <button type="button" className="tre-chip-btn" disabled={formDisabled} onClick={clearActive}><Icon name="close" size={12} />清空</button>
                  <button type="button" className="tre-chip-btn" disabled={formDisabled} onClick={invertActive}><Icon name="swap" size={12} />反转</button>
                  <button type="button" className="tre-chip-btn" disabled={formDisabled} onClick={copyInToOut}><Icon name="down" size={12} />入→出</button>
                </div>
              </div>
              <div className="tre-board-stage">
                <RelativeHexBoard
                  mode="sides"
                  radius={6}
                  value={{ in: draft.logic.reach_in, out: draft.logic.reach_out }}
                  activeSides={activeSides}
                  centerTexture={draft.textureSrc}
                  centerColor={draft.logic.style.color}
                  centerTransparent={draft.logic.style.transparent}
                  showCoords={showCoords}
                  readOnly={formDisabled}
                  onChange={(next) => setReach(next.in, next.out)}
                  onHover={setHover}
                />
                <div className="tre-board-readout">
                  <span className="d">{hover ? `dq ${hover.dq > 0 ? `+${hover.dq}` : hover.dq}, dr ${hover.dr > 0 ? `+${hover.dr}` : hover.dr} · 距离 ${hover.dist}` : '悬停地块查看相对坐标'}</span>
                </div>
                <div className="tre-board-legend" aria-hidden="true">
                  <span className="tre-legend-item"><i className="tre-legend-swatch" style={{ background: 'var(--tre-in)' }} />入</span>
                  <span className="tre-legend-item"><i className="tre-legend-swatch" style={{ background: 'var(--tre-out)' }} />出</span>
                  <span className="tre-legend-item"><i className="tre-legend-swatch" style={{ background: 'var(--tre-both)' }} />同时</span>
                </div>
              </div>
              <div className="tre-board-foot">
                <div className="tre-sel-chips">
                  <div className="tre-sel-group">
                    <span className="g-label"><i className="sw" style={{ background: 'var(--tre-in)' }} />入</span>
                    {draft.logic.reach_in.slice(0, 4).map((offset) => (
                      <span className="tre-sel-chip" key={`in-${offsetKey(offset)}`} title={`距离 ${axialOffsetDistance(offset)}`}>
                        {offsetText(offset)}
                        <button type="button" aria-label={`移除 ${offsetText(offset)}`} disabled={formDisabled} onClick={() => removeOffset('in', offset)}>×</button>
                      </span>
                    ))}
                    {draft.logic.reach_in.length === 0 && <span className="tre-empty-chips">空</span>}
                    {draft.logic.reach_in.length > 4 && <span className="tre-sel-more">+{draft.logic.reach_in.length - 4}</span>}
                  </div>
                  <div className="tre-sel-group">
                    <span className="g-label"><i className="sw" style={{ background: 'var(--tre-out)' }} />出</span>
                    {draft.logic.reach_out.slice(0, 4).map((offset) => (
                      <span className="tre-sel-chip" key={`out-${offsetKey(offset)}`} title={`距离 ${axialOffsetDistance(offset)}`}>
                        {offsetText(offset)}
                        <button type="button" aria-label={`移除 ${offsetText(offset)}`} disabled={formDisabled} onClick={() => removeOffset('out', offset)}>×</button>
                      </span>
                    ))}
                    {draft.logic.reach_out.length === 0 && <span className="tre-empty-chips">空</span>}
                    {draft.logic.reach_out.length > 4 && <span className="tre-sel-more">+{draft.logic.reach_out.length - 4}</span>}
                  </div>
                </div>
                <div className={`tre-board-warning${status.reachIn === 0 || status.reachOut === 0 ? ' on' : ''}`}>
                  <Icon name="warn" size={12} />
                  {status.reachIn === 0 ? '入集合为空：其他地块无法进入本地形' : ''}
                  {status.reachIn === 0 && status.reachOut === 0 ? '；' : ''}
                  {status.reachOut === 0 ? '出集合为空：本地形无法离开' : ''}
                </div>
              </div>
            </section>
          ) : (
            <section className="tre-rules-view" role="tabpanel">
              <div className="tre-rules-context">
                <span className="tre-context-thumb" style={{ backgroundImage: draft.textureSrc ? `url("${draft.textureSrc}")` : undefined }} aria-hidden="true" />
                <span className="tre-context-text"><b>{name}</b><span>坐标原点 = 本格 (0,0)</span></span>
                <span className="tre-context-badge">规则 <b>{draft.logic.rules.length}</b>/64</span>
                <span className="tre-context-badge">变量 无</span>
                <span className="spacer" />
                <span className="hint">relativeTile 只存相对偏移，需由「相对坐标」组件按显式锚点换算</span>
              </div>
              <TerrainTriggerEditorHost
                rules={draft.logic.rules}
                centerTexture={draft.textureSrc}
                readOnly={formDisabled}
                onChange={(rules) => updateLogic({ rules })}
              />
            </section>
          )}
        </main>

        <aside className="panel tre-right" aria-label="地块样张、行为摘要与发布检查">
          <div className="panel-head">
            <span className="panel-title"><span className="cn">地块样张</span></span>
            <span className="spacer" />
            <button type="button" className="icon-btn" title="收起" aria-label="收起检查栏" onClick={() => {
              if (window.innerWidth <= 880) document.querySelector('.tre-work')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
              else setInspectorOpen(false);
            }}>
              <Icon name="close" size={14} />
            </button>
          </div>
          <div className="panel-scroll">
            <section className="tre-specimen-card">
              <div className="tre-specimen-wrap" data-bg={specimenBg}>
                <TerrainSpecimen texture={draft.textureSrc} color={draft.logic.style.color} transparent={draft.logic.style.transparent} label={name} />
              </div>
              <div className="tre-specimen-toolbar">
                <div className="tre-seg" role="group" aria-label="样张背景">
                  {(['grid', 'dark', 'light'] as const).map((bg) => (
                    <button key={bg} type="button" className={specimenBg === bg ? 'on' : ''} onClick={() => setSpecimenBg(bg)}>{bg === 'grid' ? '棋盘底' : bg === 'dark' ? '深色' : '浅色'}</button>
                  ))}
                </div>
                <span className="tre-specimen-label">本格 · {name}</span>
              </div>
              <div className="tre-skin-actions">
                <button type="button" className="btn sm" disabled={formDisabled} onClick={() => setTextureTarget('texture')}>
                  <Icon name="upload" size={12} />替换贴图
                </button>
                <button type="button" className="btn sm ghost" disabled={formDisabled || !draft.textureSrc} onClick={() => updateDraft({ textureSrc: null, textureData: null, textureChanged: true })}>
                  <Icon name="trash" size={12} />移除
                </button>
                <span className="spacer" />
                <span className="tre-skin-meta">{draft.textureSrc ? '192×216 · ' + (draft.textureData ? '上传' : '当前') : '无贴图 · 回退色'}</span>
              </div>
            </section>

            <section className="sec">
              <div className="sec-head"><span className="cn">外观</span><span className="line" /></div>
              <div className="tre-attr-row" style={{ marginTop: 0 }}>
                <span className="tre-attr-label">回退色</span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span className="tre-color-well">
                    <input
                      type="color"
                      value={draft.logic.style.color}
                      disabled={formDisabled}
                      aria-label="贴图缺失时的回退色"
                      onChange={(event) => updateLogic({ style: { ...draft.logic.style, color: event.target.value } })}
                    />
                  </span>
                  <span className="tre-color-value">{draft.logic.style.color.toUpperCase()}</span>
                </div>
              </div>
              <div className="field-hint" style={{ marginTop: 5 }}>贴图缺失时使用；透明地形不填充。</div>
              <div className="tre-attr-row">
                <span className="tre-attr-label">透明地形</span>
                <button
                  type="button"
                  className="tre-switch"
                  role="switch"
                  aria-checked={draft.logic.style.transparent}
                  aria-label="透明地形"
                  disabled={formDisabled}
                  onClick={() => updateLogic({ style: { ...draft.logic.style, transparent: !draft.logic.style.transparent } })}
                />
              </div>
              <div className="tre-preview-row">
                <span
                  className="tre-preview-hex"
                  style={
                    draft.previewSrc || draft.textureSrc
                      ? { backgroundImage: `url("${draft.previewSrc || draft.textureSrc}")` }
                      : {
                          backgroundColor: draft.logic.style.transparent ? 'transparent' : draft.logic.style.color,
                        }
                  }
                  aria-hidden="true"
                />
                <span className="tre-preview-meta"><b>预览图</b><span>{draft.previewSrc ? '自定义预览图' : '沿用主贴图'}</span></span>
                <button type="button" className="tre-mini" title="更换预览图" disabled={formDisabled} onClick={() => setTextureTarget('preview')}>
                  <Icon name="image" size={13} />
                </button>
                {draft.previewSrc && (
                  <button type="button" className="tre-mini" title="清除预览图" disabled={formDisabled} onClick={() => updateDraft({ previewSrc: null, previewData: null, previewChanged: true })}>
                    <Icon name="close" size={11} />
                  </button>
                )}
              </div>
            </section>

            <section className="sec">
              <div className="sec-head"><span className="cn">行为摘要</span><span className="line" /></div>
              <div className="tre-behavior">
                <div className="tre-behavior-row"><span className="k">连通性</span><span className="v">{CONNECTIVITY_OPTIONS.find((entry) => entry.value === draft.logic.connectivity)?.label} · {CONNECTIVITY_OPTIONS.find((entry) => entry.value === draft.logic.connectivity)?.sub}</span></div>
                <div className="tre-behavior-row"><span className="k">据点</span><span className="v">{draft.logic.connectivity === 'FULL_BREAK' ? '不可设据点' : draft.logic.is_stronghold ? '据点' : '非据点'}</span></div>
                <div className="tre-behavior-row"><span className="k">反击</span><span className="v">{draft.logic.connectivity === 'FULL_BREAK' ? '0（固定）' : draft.logic.counter >= ASSET_COUNTER_MAX ? '∞' : `${draft.logic.counter} 次`}</span></div>
                <div className="tre-behavior-row"><span className="k">移动</span><span className="v">{draft.logic.connectivity === 'FULL_BREAK' ? '不可进入' : `出 ${draft.logic.reach_out.length} · 入 ${draft.logic.reach_in.length} · 最远 ${maxDist}`}</span></div>
                <div className="tre-behavior-row"><span className="k">视野</span><span className="v">标准六邻 + 出集合</span></div>
                <div className="tre-behavior-row"><span className="k">失活</span><span className="v">进入 {baseLabel(draft.logic.inactivity.enter)} / 接触 {baseLabel(draft.logic.inactivity.contact)} / 视同 {baseLabel(draft.logic.like)}</span></div>
                <div className="tre-behavior-row"><span className="k">外观</span><span className="v">{draft.textureSrc ? (draft.logic.style.transparent ? '已上传 · 透明' : '已上传') : draft.logic.style.transparent ? '无贴图 · 透明' : `无贴图 · ${draft.logic.style.color.toUpperCase()}`}</span></div>
              </div>
            </section>

            <section className="sec">
              <div className="sec-head"><span className="cn">发布检查</span><span className="line" /><span className="panel-count">{status.errors.length + status.warnings.length ? `${status.errors.length + status.warnings.length} 问题` : '全部通过'}</span></div>
              <div className="tre-check-list">
                <div className={`tre-check-item`} data-goto="name" onClick={() => document.getElementById('tre-name')?.focus()}>
                  <span className={`tre-check-dot ${status.nameOk ? 'ok' : 'err'}`}><Icon name={status.nameOk ? 'check' : 'close'} size={10} /></span>
                  <span className="ct"><b>地形名</b><span>{name} · {Array.from(name).length} 字符</span></span>
                </div>
                <div className="tre-check-item" data-goto="id" onClick={() => document.getElementById('tre-id-suffix')?.focus()}>
                  <span className={`tre-check-dot ${idOk ? 'ok' : 'err'}`}><Icon name={idOk ? 'check' : 'close'} size={10} /></span>
                  <span className="ct"><b>地形 ID</b><span>{fullId} · {lockedId ? '已锁定' : '发布后锁定'}</span></span>
                </div>
                <div className="tre-check-item" data-goto="texture" onClick={() => { if (!formDisabled) setTextureTarget('texture'); }}>
                  <span className={`tre-check-dot ${status.textureOk ? 'ok' : 'err'}`}><Icon name={status.textureOk ? 'check' : 'close'} size={10} /></span>
                  <span className="ct"><b>贴图</b><span>{status.textureOk ? '192×216 · 已上传' : '发布前必须上传贴图'}</span></span>
                </div>
                <div className="tre-check-item" data-goto="reach" onClick={() => setActiveTab('neighbor')}>
                  <span className={`tre-check-dot ${status.reachIn && status.reachOut ? 'ok' : 'warn'}`}><Icon name={status.reachIn && status.reachOut ? 'check' : 'warn'} size={10} /></span>
                  <span className="ct"><b>邻接关系</b><span>入 {status.reachIn} · 出 {status.reachOut}{status.reachIn === 0 || status.reachOut === 0 ? ' · 有空集合' : ''}</span></span>
                </div>
                <div className="tre-check-item" data-goto="rules" onClick={() => setActiveTab('rules')}>
                  <span className={`tre-check-dot ${status.ruleErrors ? 'err' : 'ok'}`}><Icon name={status.ruleErrors ? 'close' : 'check'} size={10} /></span>
                  <span className="ct"><b>触发规则</b><span>{draft.logic.rules.length} 条规则 · {status.ruleErrors} 错误 / {status.ruleWarnings} 警告</span></span>
                </div>
              </div>
              <div className="tre-publish-box">
                <div className="row">
                  {!formDisabled && <button type="button" className="btn" disabled={saving} onClick={() => void onSave()}><Icon name="save" size={12} />保存版本</button>}
                  {!formDisabled && <button type="button" className="btn primary" disabled={saving || !canPublish} onClick={() => void onPublish()}><Icon name="up" size={12} />{savedAsset?.published ? '已发布' : '发布'}</button>}
                </div>
                <div className="note">
                  {formDisabled ? '当前为只读版本。' : savedAsset?.published ? `已发布 v${savedAsset.version}；继续编辑并保存会生成新草稿。` : !status.textureOk ? '发布前需上传地形贴图。' : dirty ? '有未保存修改，请先保存版本。' : status.errors.length ? `发布前需处理：${status.errors[0]}` : '就绪：可以发布当前版本；发布后不可修改。'}
                </div>
              </div>
            </section>

            <section className="sec">
              <div className="sec-head"><span className="cn">版本</span><span className="line" /></div>
              <div className="tre-version-line"><span>当前草稿</span><b>{savedAsset ? `v${savedAsset.version}` : '—'}</b></div>
              <div className="tre-version-line"><span>线上版本</span><b>{latestPublished ? `v${latestPublished}` : '无'}</b></div>
              <button type="button" className="btn sm ghost" onClick={() => setNotice('版本历史暂未展开')}><Icon name="book" size={12} />查看版本历史</button>
            </section>
          </div>
        </aside>
      </div>

      {tokenMenu && (
        <div className="tre-popmenu" style={{ left: tokenMenu.left, top: tokenMenu.top }}>
          <div className="tre-pop-head">
            <span>{tokenMenu.field === 'like' ? '失活视同' : tokenMenu.field === 'enter' ? '进入失活' : '接触失活'}</span>
            <span className="spacer" />
            <span>基础地形</span>
          </div>
          <div className="tre-pop-grid">
            {(tokenMenu.field === 'like' ? likeOptions : tokenOptions).map((option) => {
              const current = tokenMenu.field === 'like' ? draft.logic.like : draft.logic.inactivity[tokenMenu.field];
              return (
                <button
                  key={option.value ?? 'none'}
                  type="button"
                  className={`tre-pop-opt${current === option.value ? ' on' : ''}`}
                  onClick={() => pickToken(tokenMenu.field, option.value)}
                >
                  <Swatch kind={option.value ?? 'none'} />
                  <span className="txt"><b>{option.label}</b><span>{option.desc}</span></span>
                </button>
              );
            })}
          </div>
          <div className="tre-pop-note">
            {tokenMenu.field === 'like'
              ? '出发格与到达格都按该地形判定；仅用于失活判定。'
              : '只影响本格；前缀地形是移动方的出发地形。'}
          </div>
        </div>
      )}

      {textureTarget && (
        <div className="tre-modal-backdrop" onClick={() => setTextureTarget(null)}>
          <div className="tre-modal" onClick={(event) => event.stopPropagation()}>
            <div className="tre-modal-head">
              <span className="tre-context-badge">PNG</span>
              <div className="mt">
                <b>{textureTarget === 'preview' ? '更换预览图' : '替换地块贴图'}</b>
                <span>六边形裁切 · 输出 192×216</span>
              </div>
              <span className="spacer" />
              <button type="button" className="icon-btn" aria-label="关闭" onClick={() => setTextureTarget(null)}>
                <Icon name="close" size={14} />
              </button>
            </div>
            <div className="tre-modal-body">
              <HexCropEditor
                key={textureTarget}
                className="tre-crop"
                initialSrc={textureTarget === 'preview' ? draft.previewSrc : draft.textureSrc}
                confirmLabel={textureTarget === 'preview' ? '使用为预览图' : '使用为主贴图'}
                onCancel={() => setTextureTarget(null)}
                onConfirm={(dataUrl) => {
                  if (textureTarget === 'preview') {
                    updateDraft({ previewSrc: dataUrl, previewData: dataUrl, previewChanged: true });
                  } else {
                    updateDraft({ textureSrc: dataUrl, textureData: dataUrl, textureChanged: true });
                  }
                  setTextureTarget(null);
                }}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
