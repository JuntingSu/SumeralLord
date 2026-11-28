// 新建组件区：来源 / 类别 / 组件 + 唯一 `+`。
import { useEffect, useMemo, useState } from 'react';
import type { ComponentDef, ComponentFamily, MacroDef, MapView } from '@dl/shared';
import { componentsOf, deriveMacroHoles } from '@dl/shared';
import { createDefaultNode } from '../model/defaults';
import { resolveAddTarget } from '../model/focus';
import { catalogLabel, macroEntryKey, splitCatalog, type MacroCatalogEntry } from '../model/macro-catalog';
import { defaultValueFor } from '../model/param-types';
import type { EditorFocus, EditorMacroNode, UidAllocator } from '../model/types';
import { importMacroAsset, useMacroCatalog } from './use-macro-catalog';
import { useEditorUi } from './context';

type BuiltinOption = { kind: 'builtin'; key: string; family: ComponentFamily; def: ComponentDef };
type MacroOption = {
  kind: 'macro';
  key: string;
  family: ComponentFamily;
  entry: MacroCatalogEntry;
};
type PickerOption = BuiltinOption | MacroOption;

const FAMILY_LABEL: Record<ComponentFamily, string> = {
  condition: '条件',
  effect: '效果',
  value: '值',
};

function familiesForFocus(focus: EditorFocus, families: ComponentFamily[]): ComponentFamily[] {
  if (focus?.kind === 'conditionArea' || focus?.kind === 'conditionSlot') return ['condition'];
  if (focus?.kind === 'effectArea' || focus?.kind === 'effectSlot') return ['effect'];
  if (focus?.kind === 'valueParam') return ['value'];
  return families;
}

function createMacroNode(macro: MacroDef, ids: UidAllocator, mapView: MapView | null): EditorMacroNode {
  const params: EditorMacroNode['params'] = {};
  for (const hole of deriveMacroHoles(macro).holes) {
    const type = macro.holeDefaults?.[hole.name] ?? hole.types[0];
    if (type) params[hole.name] = { kind: 'literal', type, value: defaultValueFor(type, mapView) };
  }
  return {
    kind: 'macro',
    uid: ids.nextUid(),
    macroId: macro.id,
    version: macro.version,
    params,
    slots: {},
  };
}

export function ComponentPicker() {
  const { state, dispatch, profile, mapView, readOnly } = useEditorUi();
  const focusFamilies = familiesForFocus(state.focus, profile.families);
  const [source, setSource] = useState<'builtin' | 'community'>('builtin');
  const [family, setFamily] = useState<ComponentFamily>(focusFamilies[0] ?? profile.families[0]);
  const [selectedKey, setSelectedKey] = useState('');
  const [error, setError] = useState('');
  const [importing, setImporting] = useState(false);
  const communityEnabled = profile.allowMacros && profile.context === 'map' && source === 'community';
  const catalog = useMacroCatalog(communityEnabled);

  useEffect(() => {
    if (!focusFamilies.includes(family)) setFamily(focusFamilies[0] ?? profile.families[0]);
  }, [focusFamilies, family, profile.families]);

  useEffect(() => {
    if (!profile.allowMacros || profile.context !== 'map') setSource('builtin');
  }, [profile.allowMacros, profile.context]);

  const options = useMemo<PickerOption[]>(() => {
    if (family === 'value' && !focusFamilies.includes('value') && focusFamilies.length > 0) return [];
    if (source === 'community') {
      const all = [...catalog.mine, ...catalog.subscribed];
      return all
        .filter((entry) => entry.family === family)
        .map((entry) => ({
          kind: 'macro' as const,
          key: macroEntryKey(entry.assetId, entry.version),
          family: entry.family,
          entry,
        }));
    }
    return componentsOf(family)
      .filter((def) => profile.isOpAllowed(family, def.op))
      .map((def) => ({ kind: 'builtin' as const, key: def.op, family, def }));
  }, [catalog.mine, catalog.subscribed, family, focusFamilies, profile, source]);

  useEffect(() => {
    if (!options.some((option) => option.key === selectedKey)) {
      setSelectedKey(options[0]?.key ?? '');
    }
  }, [options, selectedKey]);

  const selected = options.find((option) => option.key === selectedKey);
  const accepted = state.focus?.kind === 'valueParam' ? state.focus.accepted : [];
  const grouped = splitCatalog([...catalog.mine, ...catalog.subscribed].filter((entry) => entry.family === family));
  const busy = importing || (communityEnabled && catalog.loading);

  const add = (): void => {
    if (!selected || readOnly) return;
    const def = selected.kind === 'builtin' ? selected.def : undefined;
    const resolution = resolveAddTarget(
      state.focus,
      selected.family,
      def,
      accepted,
      {
        families: profile.families,
        allowMacros: profile.allowMacros,
        maxEffects: profile.maxEffects,
        effectCount: state.doc.effects.length,
        hasCondition: !!(state.doc.condition || state.doc.conditionSlot),
      },
    );
    if (resolution.disabled) {
      dispatch({ type: 'setHint', text: resolution.reason ?? '当前焦点不能新建该类别', error: true });
      return;
    }

    if (selected.kind === 'builtin') {
      const created = createDefaultNode(selected.def, selected.family, state.ids, {
        mapView,
        context: profile.context,
      });
      dispatch({
        type: 'insertNode',
        node: created.node,
        target: resolution.target,
        values: created.values,
      });
      if (resolution.mismatch && resolution.reason) {
        dispatch({ type: 'setHint', text: resolution.reason, error: true });
      } else if (resolution.notice && resolution.reason) {
        dispatch({ type: 'setHint', text: resolution.reason, error: false });
      }
      return;
    }

    setImporting(true);
    setError('');
    importMacroAsset(selected.entry.assetId, selected.entry.version)
      .then((macro) => {
        const exists = state.doc.macros.some(
          (entry) => entry.id === macro.id && entry.version === macro.version,
        );
        if (!exists) {
          dispatch({ type: 'setMacros', macros: [...state.doc.macros, macro] });
        }
        const node = createMacroNode(macro, state.ids, mapView);
        dispatch({ type: 'insertNode', node, target: resolution.target });
        if (resolution.mismatch && resolution.reason) {
          dispatch({ type: 'setHint', text: resolution.reason, error: true });
        }
      })
      .catch((reason: unknown) => {
        setError(reason instanceof Error ? reason.message : String(reason));
      })
      .finally(() => setImporting(false));
  };

  return (
    <section className="tge-create">
      <select
        className="tge-input tge-select"
        value={source}
        disabled={readOnly}
        title="来源"
        onChange={(event) => setSource(event.target.value as 'builtin' | 'community')}
      >
        <option value="builtin">系统内置</option>
        {profile.allowMacros && profile.context === 'map' && <option value="community">社区创建</option>}
      </select>
      <select
        className="tge-input tge-select"
        value={family}
        disabled={readOnly}
        title="类别"
        onChange={(event) => setFamily(event.target.value as ComponentFamily)}
      >
        {(profile.families.length > 0 ? focusFamilies : []).map((entry) => (
          <option key={entry} value={entry}>
            {FAMILY_LABEL[entry]}
          </option>
        ))}
      </select>
      <select
        className="tge-input tge-select tge-create-component"
        value={selectedKey}
        disabled={readOnly || busy || options.length === 0}
        title="组件"
        onChange={(event) => setSelectedKey(event.target.value)}
      >
        {communityEnabled && catalog.loading ? (
          <option value="">加载中…</option>
        ) : communityEnabled && options.length === 0 ? (
          <option value="">无可用宏</option>
        ) : communityEnabled ? (
          <>
            {grouped.mine.length > 0 && (
              <optgroup label="我的">
                {grouped.mine.map((entry) => (
                  <option key={macroEntryKey(entry.assetId, entry.version)} value={macroEntryKey(entry.assetId, entry.version)}>
                    {catalogLabel(entry)}
                  </option>
                ))}
              </optgroup>
            )}
            {grouped.subscribed.length > 0 && (
              <optgroup label="订阅">
                {grouped.subscribed.map((entry) => (
                  <option key={macroEntryKey(entry.assetId, entry.version)} value={macroEntryKey(entry.assetId, entry.version)}>
                    {catalogLabel(entry)}
                  </option>
                ))}
              </optgroup>
            )}
          </>
        ) : (
          options.map((option) => (
            <option key={option.key} value={option.key}>
              {option.kind === 'builtin' ? option.def.display.label : catalogLabel(option.entry)}
            </option>
          ))
        )}
      </select>
      <button
        type="button"
        className="tge-add"
        title="新建并放入当前焦点"
        disabled={readOnly || busy || !selected}
        onClick={add}
      >
        +
      </button>
      {communityEnabled && catalog.error && (
        <button type="button" className="tge-mini tge-picker-error" title={catalog.error} onClick={catalog.reload}>
          ↻
        </button>
      )}
      {error && <span className="tge-picker-error-dot" title={error} />}
    </section>
  );
}
