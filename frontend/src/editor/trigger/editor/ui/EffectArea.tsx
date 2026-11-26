// 效果区：垂直列表，顺序即执行顺序；显式插入缝隙；插槽占位与普通效果条目共存。
import { Fragment } from 'react';
import { isSlotEntry } from '../model/types';
import { ComponentCard } from './ComponentCard';
import { DropZone } from './DragLayer';
import { SlotEntryRow } from './SlotEntryRow';
import { useEditorUi } from './context';

export function EffectArea() {
  const { state, dispatch, profile, readOnly, slotLabels } = useEditorUi();
  const effects = state.doc.effects;
  const visible = profile.maxEffects === 1 ? effects.slice(0, 1) : effects;
  const hideAdd = profile.maxEffects === 1 && effects.length >= profile.maxEffects;

  return (
    <section className="tge-region tge-region-effect">
      <div className="tge-region-head tge-head-eff">则</div>
      <div className="tge-effect-list">
        {visible.map((entry, index) => (
          <Fragment key={entry.uid}>
            <DropZone
              target={{ kind: 'effectGap', index }}
              className="tge-effect-gap"
              onActivate={() => dispatch({ type: 'setFocus', focus: { kind: 'effectArea', index } })}
              disabled={readOnly}
              title="插入效果，或把效果插槽拖到这里整条占位"
            />
            {isSlotEntry(entry) ? (
              <SlotEntryRow
                label={slotLabels?.[entry.name] ?? entry.name}
                name={entry.name}
                disabled={readOnly}
                onRemove={() => dispatch({ type: 'removeSlotEntry', uid: entry.uid })}
              />
            ) : (
              <ComponentCard
                node={entry}
                dragSource="effects"
                focusTarget={{ kind: 'effectArea', index }}
              />
            )}
          </Fragment>
        ))}
        {!hideAdd && (
          <DropZone
            target={{ kind: 'effectGap', index: visible.length }}
            className={visible.length === 0 ? 'tge-empty-zone' : 'tge-effect-gap tge-effect-gap-end'}
            onActivate={() =>
              dispatch({ type: 'setFocus', focus: { kind: 'effectArea', index: visible.length } })
            }
            disabled={readOnly}
            title="拖入效果，或点击后按 +"
          >
            {visible.length === 0 ? (
              <span className="tge-empty-text">拖入效果到这里，或从上方新建</span>
            ) : (
              <span className="tge-gap-plus">＋</span>
            )}
          </DropZone>
        )}
      </div>
    </section>
  );
}
