// 游离组件区：条件/效果卡片 + 值紧凑行；提交时整体丢弃。
import { countValueReferences, isMacroNode, nodeCid, nodeDef } from '../model/nodes';
import type { EditorNode } from '../model/types';
import { ComponentCard } from './ComponentCard';
import { Draggable, DropZone } from './DragLayer';
import { useEditorUi } from './context';

export function FreeArea() {
  const { state, dispatch, readOnly } = useEditorUi();
  const free = state.doc.free;
  const values = state.doc.values;
  const empty = free.length === 0 && values.length === 0;

  return (
    <section className="tge-region tge-region-free">
      <div className="tge-region-head">游离组件区</div>
      <DropZone
        target={{ kind: 'free' }}
        className={empty ? 'tge-empty-zone' : 'tge-free-zone'}
        onActivate={() => dispatch({ type: 'setFocus', focus: { kind: 'free' } })}
        disabled={readOnly}
        title="拖到这里移出结构"
      >
        {empty ? (
          <span className="tge-empty-text">拖入组件或值到这里草稿</span>
        ) : (
          <>
            {free.map((node) => (
              <ComponentCard
                key={node.uid}
                node={node}
                dragSource="free"
                focusTarget={{ kind: 'free' }}
              />
            ))}
            {values.map((value) => (
              <FreeValueRow key={value.uid} value={value} />
            ))}
          </>
        )}
      </DropZone>
    </section>
  );
}

function FreeValueRow({ value }: { value: EditorNode }) {
  const { state, dispatch, readOnly } = useEditorUi();
  const refs = countValueReferences(state.doc, value.uid);
  const label = isMacroNode(value) ? `宏 ${value.macroId}@${value.version}` : nodeDef(value)?.display.label ?? value.op;
  const cid = nodeCid(value);

  return (
    <Draggable
      payload={{ kind: 'value', uid: value.uid }}
      label={label}
      disabled={readOnly}
      className={`tge-value-row${state.doc.selection.valueUid === value.uid ? ' tge-value-row-on' : ''}`}
      onClick={() => dispatch({ type: 'selectValue', uid: value.uid })}
    >
      <span className="tge-drag-handle" aria-hidden>
        ⠿
      </span>
      <span className="tge-value-name">{label}</span>
      {cid && <span className="tge-cid">{cid}</span>}      {refs > 0 && <span className="tge-ref-count">已引用 ×{refs}</span>}
    </Draggable>
  );
}
