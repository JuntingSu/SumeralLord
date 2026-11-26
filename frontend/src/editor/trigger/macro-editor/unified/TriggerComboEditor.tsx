// 触发器组合：结构列 + 五区宏体 + 符号坞值区 + when/then 两段展示（预览同时显示）。
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ComponentPicker } from '../../editor/ui/ComponentPicker';
import { createMacroPickerHost } from '../../editor/pickers/macro-picker-host';
import { InfoPanel } from '../InfoPanel';
import { Preview } from '../Preview';
import { SymbolDock } from '../SymbolDock';
import { ValidationPanel } from '../ValidationPanel';
import type { SymbolSelect } from '../SentenceCard';
import { buildTriggerMacroDraft, type TriggerMacroApi } from '../trigger-mode/session';
import { createTriggerBodyProfile } from '../trigger-mode/profile';
import { DisplayTemplates, type DisplayBlock } from './DisplayTemplates';
import { MacroBody } from './MacroBody';
import { MacroFrame } from './MacroFrame';
import { StructureColumn, delayText, type TriggerPropsPatch, type TriggerRowView } from './StructureColumn';
import type { EditorChrome } from './chrome';

export function TriggerComboEditor({
  api,
  chrome,
  onLabelChange,
}: {
  api: TriggerMacroApi;
  chrome: EditorChrome;
  onLabelChange: (label: string) => void;
}) {
  const [structureOpen, setStructureOpen] = useState(true);
  const [selected, setSelected] = useState<SymbolSelect | null>(() => {
    const first = api.holeInfos[0];
    return first ? { kind: 'hole', id: first.name } : null;
  });
  const activeUid = api.draft.activeUid;
  const [tplKey, setTplKey] = useState<'when' | 'then'>('when');

  const pickers = useMemo(() => createMacroPickerHost(), []);
  const profile = useMemo(
    () =>
      createTriggerBodyProfile({
        pickers,
        localId: api.activeBody.localId,
        buildMacro: (doc) => {
          try {
            return buildTriggerMacroDraft(api.draft, [], doc);
          } catch {
            return null;
          }
        },
        buildError: api.buildError,
      }),
    [pickers, api.activeBody.localId, api.draft, api.buildError],
  );

  const rows: TriggerRowView[] = api.draft.triggers.map((body) => ({
    uid: body.uid,
    localId: body.localId,
    priority: body.priority,
    once: body.once,
    repeatable: body.repeatable,
    delay: body.delay,
  }));

  const patchBody = (uid: string, patch: Record<string, unknown>): void => {
    api.setDraft((draft) => ({
      ...draft,
      triggers: draft.triggers.map((body) => (body.uid === uid ? { ...body, ...patch } : body)),
    }));
  };

  const onProps = (uid: string, patch: TriggerPropsPatch): void => {
    const next: Record<string, unknown> = {};
    if (patch.localId !== undefined) next.localId = patch.localId;
    if (patch.priority !== undefined) next.priority = patch.priority;
    if (patch.once !== undefined) next.once = patch.once;
    if (patch.delay !== undefined) next.delay = patch.delay;
    patchBody(uid, next);
  };

  const locateNode = useCallback((uid: string) => {
    requestAnimationFrame(() => {
      const element = document.querySelector(`[data-uid="${uid}"]`);
      if (!(element instanceof HTMLElement)) return;
      element.scrollIntoView({ block: 'center', behavior: 'smooth' });
      element.classList.add('flash');
      window.setTimeout(() => element.classList.remove('flash'), 1100);
    });
  }, []);

  // 换内部触发器后，符号选中项可能已不存在；回到第一个参数洞
  useEffect(() => {
    setSelected(api.holeInfos[0] ? { kind: 'hole', id: api.holeInfos[0].name } : null);
    // 只在切换内部触发器时重置
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeUid]);

  useEffect(() => {
    if (!selected && api.holeInfos[0]) setSelected({ kind: 'hole', id: api.holeInfos[0].name });
  }, [api.holeInfos, selected]);

  const whenBlock: DisplayBlock = {
    key: 'when',
    label: '条件区',
    segments: api.draft.when,
    onChange: api.setWhen,
  };
  const thenBlock: DisplayBlock = {
    key: 'then',
    label: '效果区',
    segments: api.draft.then,
    onChange: api.setThen,
  };
  const blocks = [whenBlock, thenBlock];

  return (
    <MacroFrame
      kind="trigger"
      assetName={chrome.assetName}
      setAssetName={chrome.setAssetName}
      dirty={chrome.dirty}
      busy={chrome.busy}
      issues={api.issues}
      canUndo={false}
      onUndo={() => undefined}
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
          family="trigger"
          kindText="触发器组合"
          version={api.draft.version}
          macroId={api.draft.id}
          setMacroId={(id) => api.setDraft((draft) => ({ ...draft, id }))}
          label={api.draft.label}
          setLabel={onLabelChange}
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
      structure={
        structureOpen ? (
          <StructureColumn
            rows={rows}
            activeUid={api.draft.activeUid}
            onSelect={api.switchBody}
            onAdd={api.addBody}
            onRemove={api.removeBody}
            onRename={(uid, localId) => patchBody(uid, { localId })}
            onProps={onProps}
            onClose={() => setStructureOpen(false)}
          />
        ) : null
      }
      body={
        <MacroBody
          state={api.editor}
          dispatch={api.dispatch}
          profile={profile}
          issues={api.bodyIssues}
          mapView={null}
          picker={<ComponentPicker />}
          header={
            <div className="cv-title">
              <strong>宏体</strong>
              {structureOpen ? (
                <span className="u-cv-chip">T{rows.findIndex((row) => row.uid === api.draft.activeUid) + 1} · {api.activeBody.localId}</span>
              ) : (
                <button
                  type="button"
                  className="u-cv-chip"
                  title="展开结构与触发器属性"
                  onClick={() => setStructureOpen(true)}
                >
                  <span>T{rows.findIndex((row) => row.uid === api.draft.activeUid) + 1} · {api.activeBody.localId}</span>
                </button>
              )}
              <span className="canvas-meta">
                <span>优先级 {api.activeBody.priority}</span>
                <span className="dot" />
                <span>{api.activeBody.once ? '一次性' : '每次触发'}</span>
                <span className="dot" />
                <span>延迟 {delayText(api.activeBody.delay)}</span>
              </span>
            </div>
          }
          values={
            <SymbolDock
              api={api.symbolApi}
              selected={selected}
              onSelect={setSelected}
              onNewHole={() => {
                const name = api.createHole();
                setSelected({ kind: 'hole', id: name });
                return name;
              }}
              onNewSlot={() => {
                const name = api.symbolApi.newSlot('effect');
                setSelected({ kind: 'slot', id: name });
                return name;
              }}
              collapsed={false}
              onToggle={() => undefined}
              onLocateNode={locateNode}
            />
          }
          showCondition
          showEffect
          slotRefs={api.draft.slots.map((slot) => slot.name)}
          holeOptions={api.holeInfos.map((hole) => hole.name)}
          holeTypes={Object.fromEntries(api.holeInfos.map((hole) => [hole.name, hole.types]))}
          slotLabels={Object.fromEntries(api.draft.slots.map((slot) => [slot.name, slot.label ?? slot.name]))}
          createHole={api.createHole}
          renameHole={api.symbolApi.renameHole}
        />
      }
      side={
        <>
          <DisplayTemplates
            blocks={blocks}
            activeKey={tplKey}
            onActiveChange={(key) => setTplKey(key === 'then' ? 'then' : 'when')}
            holes={api.holeInfos}
            slots={api.slotInfos}
            onSelectSymbol={setSelected}
            countSegments={[...api.draft.when, ...api.draft.then]}
          />
          <Preview
            source={{
              label: api.draft.label,
              version: api.draft.version,
              family: 'trigger',
              blocks: [
                { key: 'when', segments: api.draft.when },
                { key: 'then', segments: api.draft.then },
              ],
              holes: api.holeInfos,
              slots: api.slotInfos,
            }}
            onSelectSymbol={setSelected}
          />
          <ValidationPanel issues={api.issues} onJump={() => undefined} />
        </>
      }
    />
  );
}
