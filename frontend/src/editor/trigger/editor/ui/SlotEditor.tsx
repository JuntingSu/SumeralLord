// slot 缺口：整行 drop zone；支持 single/list 与宏槽引用。
import type { SlotDef } from '@dl/shared';
import { findValueMaster, isSlotRef } from '../model/nodes';
import type { EditorFocus, EditorNode } from '../model/types';
import { ComponentCard } from './ComponentCard';
import { DropZone } from './DragLayer';
import { useEditorUi } from './context';

export function SlotEditor({
  parent,
  slot,
  allowRemove,
}: {
  parent: EditorNode;
  slot: SlotDef;
  allowRemove: boolean;
}) {
  const { state, dispatch, profile, readOnly, slotRefs } = useEditorUi();
  const node = findValueMaster(state.doc, parent.uid) ?? parent;
  const current = node.slots[slot.name];
  const children = current && !isSlotRef(current) ? (Array.isArray(current) ? current : [current]) : [];
  const empty = children.length === 0;
  const target =
    slot.slotKind === 'condition'
      ? ({ kind: 'conditionSlot', nodeUid: node.uid, slot: slot.name } as const)
      : ({ kind: 'effectSlot', nodeUid: node.uid, slot: slot.name } as const);
  const focus: EditorFocus =
    slot.slotKind === 'condition'
      ? { kind: 'conditionSlot', nodeUid: node.uid, slot: slot.name }
      : { kind: 'effectSlot', nodeUid: node.uid, slot: slot.name };

  return (
    <div className={`tge-slot-editor tge-slot-editor-${slot.cardinality}`}>
      <div className="tge-slot-label">
        {slot.label ?? slot.name}
        {slot.optional && slot.cardinality === 'single' ? '（可空）' : ''}
      </div>
      {isSlotRef(current) && (
        <div className="tge-slot-ref">
          <span>槽位：{current.name}</span>
          <button
            type="button"
            className="tge-mini"
            title="取消槽引用"
            disabled={readOnly}
            onClick={() => dispatch({ type: 'setSlotRef', nodeUid: node.uid, slot: slot.name, name: null })}
          >
            ×
          </button>
        </div>
      )}
      {children.map((child) => (
        <div key={child.uid} className="tge-slot-child">
          <ComponentCard
            node={child}
            dragSource="slot"
            focusTarget={focus}
            allowRemove={allowRemove}
          />
        </div>
      ))}
      <DropZone
        target={target}
        className={empty ? 'tge-slot-empty' : 'tge-slot-gap'}
        onActivate={() => dispatch({ type: 'setFocus', focus })}
        disabled={readOnly}
        title="拖入组件，或点击后按 +"
      >
        {empty ? '拖入组件到这里' : '＋'}
      </DropZone>
      {profile.allowSlotRef && slotRefs && slotRefs.length > 0 && (
        <select
          className="tge-input tge-select tge-slot-ref-select"
          value={isSlotRef(current) ? current.name : ''}
          disabled={readOnly}
          title="使用宏槽位"
          onChange={(event) =>
            dispatch({
              type: 'setSlotRef',
              nodeUid: node.uid,
              slot: slot.name,
              name: event.target.value || null,
            })
          }
        >
          <option value="">不使用槽位</option>
          {slotRefs.map((name) => (
            <option key={name} value={name}>
              槽位：{name}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}
