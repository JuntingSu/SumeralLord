// 值编辑区：所有值切换条 + 当前值参数（复用 ComponentCard/ParamControl）。
import { countValueReferences, nodeCid } from '../model/nodes';
import { nodeTitle } from '../model/summary';
import { ComponentCard } from './ComponentCard';
import { DropZone } from './DragLayer';
import { useEditorUi } from './context';

export function ValueEditor({ bodyOnly = false }: { bodyOnly?: boolean }) {
  const { state, dispatch, readOnly } = useEditorUi();
  const values = state.doc.values;
  const selection = state.doc.selection;
  const selectedUid = bodyOnly ? values[0]?.uid ?? null : selection.valueUid ?? values[0]?.uid ?? null;
  const selected = selectedUid ? values.find((value) => value.uid === selectedUid) : undefined;
  const trail = bodyOnly
    ? selectedUid
      ? [selectedUid]
      : []
    : selection.valueUid
      ? selection.valueTrail
      : selectedUid
        ? [selectedUid]
        : [];

  if (values.length === 0) {
    return (
      <section className="tge-region tge-region-values">
        <div className="tge-region-head">值编辑区</div>
        <div className="tge-empty-zone">
          <span className="tge-empty-text">新建的值会出现在这里</span>
        </div>
      </section>
    );
  }

  return (
    <section className="tge-region tge-region-values">
      {!bodyOnly && <div className="tge-region-head">值编辑区</div>}
      {!bodyOnly && (
        <DropZone
          target={{ kind: 'valueList' }}
          className="tge-value-tabs"
          onActivate={() => dispatch({ type: 'setFocus', focus: { kind: 'valueList' } })}
          disabled={readOnly}
          title="拖到这里解除参数附加"
        >
          {values.map((value) => {
            const refs = countValueReferences(state.doc, value.uid);
            const cid = nodeCid(value);
            return (
              <button
                key={value.uid}
                type="button"
                className={`tge-value-tab${value.uid === selectedUid ? ' tge-value-tab-on' : ''}`}
                title={cid ? `cid ${cid}` : undefined}
                onClick={() => dispatch({ type: 'selectValue', uid: value.uid })}
              >
                {nodeTitle(value)}
                {cid && <span className="tge-value-tab-cid">{cid}</span>}
                {refs > 0 && <span className="tge-dot" aria-label="已附加" />}
              </button>
            );
          })}
        </DropZone>
      )}

      {trail.length > 1 && (
        <div className="tge-breadcrumb">
          {trail.slice(0, -1).map((uid) => {
            const node = values.find((value) => value.uid === uid);
            return node ? (
              <button
                key={uid}
                type="button"
                className="tge-mini"
                onClick={() => dispatch({ type: 'selectValue', uid, trail: trail.slice(0, trail.indexOf(uid) + 1) })}
              >
                {nodeTitle(node)}
              </button>
            ) : null;
          })}
          <span className="tge-breadcrumb-sep">/</span>
          <span className="tge-breadcrumb-current">{selected ? nodeTitle(selected) : ''}</span>
        </div>
      )}

      {selected && (
        <div className="tge-value-body">
          <ComponentCard
            node={selected}
            dragSource="free"
            focusTarget={{ kind: 'valueList' }}
          />
        </div>
      )}
    </section>
  );
}
