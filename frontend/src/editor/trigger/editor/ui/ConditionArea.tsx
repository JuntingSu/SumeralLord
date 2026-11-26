// 条件区：单根条件树；也可以整段交给条件插槽占位。
import { ComponentCard } from './ComponentCard';
import { DropZone } from './DragLayer';
import { SlotEntryRow } from './SlotEntryRow';
import { useEditorUi } from './context';

export function ConditionArea() {
  const { state, dispatch, readOnly, slotLabels } = useEditorUi();
  const condition = state.doc.condition;
  const slot = state.doc.conditionSlot ?? null;

  return (
    <section className="tge-region tge-region-condition">
      <div className="tge-region-head tge-head-cond">当</div>
      <DropZone
        target={{ kind: 'conditionRoot' }}
        className={condition || slot ? 'tge-cond-zone' : 'tge-empty-zone'}
        onActivate={() => dispatch({ type: 'setFocus', focus: { kind: 'conditionArea' } })}
        disabled={readOnly}
        title="拖入条件，或把条件插槽拖到这里整段占位"
      >
        {condition ? (
          <ComponentCard
            node={condition}
            dragSource="condition"
            focusTarget={{ kind: 'conditionArea' }}
            allowRemove={false}
          />
        ) : slot ? (
          <SlotEntryRow
            cond
            label={slotLabels?.[slot] ?? slot}
            name={slot}
            disabled={readOnly}
            onRemove={() => dispatch({ type: 'clearConditionSlot' })}
          />
        ) : (
          <span className="tge-empty-text">拖入条件到这里，或从上方新建</span>
        )}
      </DropZone>
    </section>
  );
}
