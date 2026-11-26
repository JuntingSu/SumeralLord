// 组件宏：统一外壳 + 五区宏体（按形态锁区）+ 符号坞值区 + 展示文本。
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { DisplaySegment } from '@dl/shared';
import { ComponentPicker } from '../../editor/ui/ComponentPicker';
import { InfoPanel } from '../InfoPanel';
import { Preview } from '../Preview';
import { SymbolDock } from '../SymbolDock';
import { ValidationPanel } from '../ValidationPanel';
import type { SymbolSelect } from '../SentenceCard';
import { famName } from '../model/labels';
import { symbolApiFromMacroEditor } from '../model/symbol-api';
import type { MacroEditorApi } from './../use-macro-editor';
import { DisplayTemplates, type DisplayBlock } from './DisplayTemplates';
import { MacroBody } from './MacroBody';
import { MacroFrame } from './MacroFrame';
import type { EditorChrome } from './chrome';

export function ComponentMacroEditor({
  api,
  chrome,
}: {
  api: MacroEditorApi;
  chrome: EditorChrome;
}) {
  const family = api.meta.family;
  const [dockCollapsed, setDockCollapsed] = useState(false);
  const [selected, setSelected] = useState<SymbolSelect | null>(() => {
    if (family === 'value' && api.state.doc.values[0]) return { kind: 'value', id: api.state.doc.values[0].uid };
    const hole = api.holes.find((entry) => entry.formal) ?? api.holes[0];
    return hole ? { kind: 'hole', id: hole.name } : null;
  });

  useEffect(() => {
    const uid = api.state.doc.selection.valueUid;
    if (uid) setSelected({ kind: 'value', id: uid });
  }, [api.state.doc.selection.valueUid]);

  const symbolApi = useMemo(() => symbolApiFromMacroEditor(api), [api]);

  const locateNode = useCallback((uid: string) => {
    requestAnimationFrame(() => {
      const element = document.querySelector(`[data-uid="${uid}"]`);
      if (!(element instanceof HTMLElement)) return;
      element.scrollIntoView({ block: 'center', behavior: 'smooth' });
      element.classList.add('flash');
      window.setTimeout(() => element.classList.remove('flash'), 1100);
    });
  }, []);

  const setTemplate = (next: DisplaySegment[]): void => {
    api.setMeta((current) => ({ ...current, display: { ...current.display, template: next } }));
  };

  const blocks: DisplayBlock[] = useMemo(() => {
    if (family === 'value') {
      return [{ key: 'value', label: '值展示', segments: api.meta.display.template, onChange: setTemplate }];
    }
    return [
      {
        key: 'condition',
        label: '条件区',
        segments: family === 'condition' ? api.meta.display.template : [],
        onChange: setTemplate,
        ...(family === 'condition' ? {} : { disabledReason: '条件宏才有条件区展示' }),
      },
      {
        key: 'then',
        label: '效果区',
        segments: family === 'effect' ? api.meta.display.template : [],
        onChange: setTemplate,
        ...(family === 'effect' ? {} : { disabledReason: '效果宏才有条件区展示' }),
      },
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [family, api.meta.display.template]);

  const preferred = family === 'value' ? 'value' : family === 'effect' ? 'then' : 'condition';
  const [tplKey, setTplKey] = useState(preferred);
  useEffect(() => setTplKey(preferred), [preferred]);

  const enabledBlocks = blocks.filter((block) => !block.disabledReason);

  const countsText =
    family === 'effect'
      ? `${api.state.doc.effects.length} 个顶层效果`
      : family === 'condition'
        ? api.state.doc.condition
          ? '1 个条件根'
          : '未放置条件'
        : api.state.doc.values.length > 0
          ? '1 个值根'
          : '未放置值';

  return (
    <MacroFrame
      kind={family}
      assetName={chrome.assetName}
      setAssetName={chrome.setAssetName}
      dirty={chrome.dirty}
      busy={chrome.busy}
      issues={api.issues}
      canUndo={api.state.past.length > 0}
      onUndo={() => api.dispatch({ type: 'undo' })}
      onBack={chrome.onBack}
      onSave={chrome.onSave}
      onPublish={chrome.onPublish}
      onSwitch={chrome.onSwitch}
      onNew={chrome.onNew}
      catalog={chrome.catalog}
      currentAssetId={chrome.assetId}
      toast={chrome.toast}
      info={({ close }) => (
        <InfoPanel
          family={family}
          kindText={`${famName(family)}宏`}
          version={api.meta.version}
          macroId={api.meta.id}
          setMacroId={(id) => api.setMeta((current) => ({ ...current, id }))}
          label={api.meta.display.label}
          setLabel={(label) => api.setMeta((current) => ({ ...current, display: { ...current.display, label } }))}
          assetName={chrome.assetName}
          setAssetName={chrome.setAssetName}
          description={chrome.description}
          setDescription={chrome.setDescription}
          tags={chrome.tags}
          setTags={chrome.setTags}
          cover={chrome.cover}
          onPickCover={chrome.onPickCover}
          onRemoveCover={chrome.onRemoveCover}
          onClose={close}
        />
      )}
      body={
        <MacroBody
          state={api.state}
          dispatch={api.dispatch}
          profile={api.profile}
          issues={api.issues}
          mapView={null}
          picker={<ComponentPicker />}
          header={
            <div className="cv-title">
              <strong>宏体</strong>
              <span className="u-cv-chip neutral">宏体 · 单根</span>
              <span className="canvas-meta">
                <span>{famName(family)}宏</span>
                <span className="dot" />
                <span>{countsText}</span>
              </span>
            </div>
          }
          values={
            <SymbolDock
              api={symbolApi}
              selected={selected}
              onSelect={setSelected}
              onNewHole={() => {
                const name = api.newHole();
                setSelected({ kind: 'hole', id: name });
                return name;
              }}
              onNewSlot={() => {
                const name = api.newSlot(family === 'effect' ? 'effect' : 'condition');
                setSelected({ kind: 'slot', id: name });
                return name;
              }}
              collapsed={dockCollapsed}
              onToggle={() => setDockCollapsed((value) => !value)}
              onLocateNode={locateNode}
            />
          }
          showCondition={family === 'condition'}
          showEffect={family === 'effect'}
          conditionLockedReason={family === 'value' ? '值宏没有条件区' : '效果宏没有条件区'}
          effectLockedReason={family === 'value' ? '值宏没有效果区' : '条件宏没有效果区'}
          slotRefs={api.slotRefs}
          holeOptions={api.holeOptions}
          holeTypes={Object.fromEntries(api.holes.map((hole) => [hole.name, hole.types]))}
          slotLabels={Object.fromEntries(api.slots.map((info) => [info.slot.name, info.annotation]))}
          createHole={api.newHole}
          renameHole={api.renameHole}
        />
      }
      side={
        <>
          <DisplayTemplates
            blocks={blocks}
            activeKey={tplKey}
            onActiveChange={setTplKey}
            holes={api.holes}
            slots={api.slots}
            onSelectSymbol={setSelected}
          />
          <Preview
            source={{
              label: api.meta.display.label,
              version: api.meta.version,
              family,
              blocks: enabledBlocks.map((block) => ({ key: block.key, segments: block.segments })),
              holes: api.holes,
              slots: api.slots,
            }}
            onSelectSymbol={setSelected}
          />
          <ValidationPanel issues={api.issues} onJump={() => undefined} />
        </>
      }
    />
  );
}
