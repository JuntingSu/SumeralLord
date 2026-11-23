// 条件区：单根条件树。
import { ComponentCard } from './ComponentCard';
import { DropZone } from './DragLayer';
import { useEditorUi } from './context';

export function ConditionArea() {
  const { state, dispatch, readOnly } = useEditorUi();
  const condition = state.doc.condition;

  return (
    <section className="tge-region tge-region-condition">
      <div className="tge-region-head tge-head-cond">当</div>
      <DropZone
        target={{ kind: 'conditionRoot' }}
        className={condition ? 'tge-cond-zone' : 'tge-empty-zone'}
        onActivate={() => dispatch({ type: 'setFocus', focus: { kind: 'conditionArea' } })}
        disabled={readOnly}
        title="拖入条件，或点击后按 +"
      >
        {condition ? (
          <ComponentCard
            node={condition}
            dragSource="condition"
            focusTarget={{ kind: 'conditionArea' }}
            allowRemove={false}
          />
        ) : (
          <span className="tge-empty-text">拖入条件到这里，或从上方新建</span>
        )}
      </DropZone>
    </section>
  );
}
