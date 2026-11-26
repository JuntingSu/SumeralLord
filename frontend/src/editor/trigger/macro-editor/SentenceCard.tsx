// 宏体句子卡：display.template 直接驱动；参数位复用内联 ParamSlot。
import type { ReactNode } from 'react';
import type { ComponentDef, DisplaySegment, ParamDef, SlotDef } from '@dl/shared';
import { getComponent } from '@dl/shared';
import { isSlotRef } from '../editor/model/nodes';
import { isFirstLiteralUse } from '../editor/model/first-use';
import type { EditorNode } from '../editor/model/types';
import { DropZone, useDrag } from '../editor/ui/DragLayer';
import { useEditorUi } from '../editor/ui/context';
import { Icon } from '../../../components/Icon';
import { InlineParam } from './InlineParam';
import { slotCardinalityLabel } from './model/labels';
import type { HoleInfo, SlotInfo } from './model/holes';

export interface SymbolSelect {
  kind: 'hole' | 'slot' | 'value';
  id: string;
}

interface SentenceCardProps {
  node: EditorNode;
  index?: number;
  total?: number;
  root?: boolean;
  holes: HoleInfo[];
  slots: SlotInfo[];
  onNewHole: () => string;
  onSelectSymbol: (symbol: SymbolSelect) => void;
}

function paramOf(def: ComponentDef, key: string): ParamDef | undefined {
  return def.params.find((param) => param.key === key) ?? def.params.find((param) => param.key === key.split('.')[1]);
}

export function SentenceCard({
  node,
  index = 0,
  total = 1,
  root = false,
  holes,
  slots,
  onNewHole,
  onSelectSymbol,
}: SentenceCardProps) {
  const { state, dispatch, textIdsBefore } = useEditorUi();
  const { start, end } = useDrag();
  if (node.kind === 'macro') {
    return (
      <article className="card">
        <div className="card-head">
          <span className="grip" aria-hidden="true"><Icon name="grip" size={12} /></span>
          <span className="fam-glyph"><Icon name="value" size={12} /></span>
          <span className="card-title">宏引用</span>
          <code className="op-id-chip">{node.macroId}@{node.version}</code>
        </div>
        <div className="sentence">此宏引用来自旧数据，请改为普通组件。</div>
      </article>
    );
  }

  const def = getComponent(node.family, node.op);
  if (!def) {
    return (
      <article className="card">
        <div className="sentence">未知组件 {node.op}</div>
      </article>
    );
  }

  const renderSegment = (segment: DisplaySegment, key: string): ReactNode => {
    switch (segment.kind) {
      case 'text':
        return <span className="txt" key={key}>{segment.text}</span>;
      case 'group':
        return (
          <span className="txt" key={key}>
            {segment.segments.map((inner, i) => renderSegment(inner, `${key}.${i}`))}
          </span>
        );
      case 'firstUse':
        // 同一 id 只在首次出现处展示"定义内容"，其余是引用。
        return isFirstLiteralUse(state.doc, node, segment.key, textIdsBefore) ? (
          <span className="txt" key={key}>
            {segment.segments.map((inner, i) => renderSegment(inner, `${key}.${i}`))}
          </span>
        ) : null;
      case 'param':
      case 'list': {
        const param = paramOf(def, segment.kind === 'param' ? segment.key : segment.key);
        if (!param) return <span className="chip chip-invalid" key={key}>未知参数 {segment.key}</span>;
        const accepted = param.type.kind === 'static' ? param.type.accepted : [];
        return (
          <InlineParam
            key={key}
            node={node}
            param={param}
            path={param.key}
            accepted={accepted}
          />
        );
      }
      case 'patch': {
        const keys =
          segment.keys ??
          def.params.filter((param) => param.patch).map((param) => param.key);
        if (keys.length === 0) return null;
        return (
          <span className="patch-inline" key={key}>
            {keys.map((patchKey) => {
              const param = def.params.find((entry) => entry.key === patchKey);
              if (!param) return null;
              return (
                <span className="patch-item" key={patchKey}>
                  <span className="pk">{param.label ?? param.key}</span>
                  <InlineParam
                    node={node}
                    param={param}
                    path={`patch.${param.key}`}
                    accepted={param.type.kind === 'static' ? param.type.accepted : []}
                  />
                </span>
              );
            })}
          </span>
        );
      }
      case 'slot':
        return (
          <span className="slot-label" key={key}>
            ［{slots.find((info) => info.slot.name === segment.name)?.annotation ?? segment.name}］
          </span>
        );
    }
  };

  return (
    <article className="card" data-node-uid={node.uid} data-family={node.family}>
      <div className="card-head">
        <span
          className="grip"
          draggable
          title="拖动组件"
          aria-label="拖动组件"
          onDragStart={(event) =>
            start(
              { kind: 'node', uid: node.uid, family: node.family, source: 'slot' },
              def.display.label,
              event,
            )
          }
          onDragEnd={end}
        >
          <Icon name="grip" size={12} />
        </span>
        {root && total > 1 && (
          <span className="idx">{String(index + 1).padStart(2, '0')}</span>
        )}
        <span className="fam-glyph">
          <Icon name={node.family === 'condition' ? 'condition' : node.family === 'effect' ? 'effect' : 'value'} size={12} />
        </span>
        <span className="card-title">{def.display.label}</span>
        <code className="op-id-chip">{node.op}</code>
        <span className="spacer" />
        <span className="card-actions">
          <button
            type="button"
            className="mini"
            title="复制"
            aria-label="复制"
            onClick={() => dispatch({ type: 'copyNode', uid: node.uid })}
          >
            <Icon name="copy" size={12} />
          </button>
          <button
            type="button"
            className="mini danger"
            title="删除"
            aria-label="删除"
            onClick={() => dispatch({ type: 'removeNode', uid: node.uid })}
          >
            <Icon name="trash" size={12} />
          </button>
        </span>
      </div>
      <div className="sentence">
        {def.display.template.map((segment, i) => renderSegment(segment, `${node.uid}.${i}`))}
      </div>
      {def.slots && def.slots.length > 0 && (
        <div className="slots-zone">
          {def.slots.map((slot) => (
            <SlotBlock
              key={slot.name}
              parent={node}
              slot={slot}
              holes={holes}
              slots={slots}
              onNewHole={onNewHole}
              onSelectSymbol={onSelectSymbol}
            />
          ))}
        </div>
      )}
    </article>
  );
}

export function SlotBlock({
  parent,
  slot,
  holes,
  slots,
  onNewHole,
  onSelectSymbol,
}: {
  parent: EditorNode;
  slot: SlotDef;
  holes: HoleInfo[];
  slots: SlotInfo[];
  onNewHole: () => string;
  onSelectSymbol: (symbol: SymbolSelect) => void;
}) {
  const { dispatch, profile, slotRefs } = useEditorUi();
  const current = parent.slots[slot.name];
  const children =
    current && !isSlotRef(current) ? (Array.isArray(current) ? current : [current]) : [];
  const ref = isSlotRef(current) ? current : null;
  const target =
    slot.slotKind === 'condition'
      ? ({ kind: 'conditionSlot', nodeUid: parent.uid, slot: slot.name } as const)
      : ({ kind: 'effectSlot', nodeUid: parent.uid, slot: slot.name } as const);
  const label = slots.find((info) => info.slot.name === slot.name)?.annotation ?? slot.label ?? slot.name;

  return (
    <div className="branch" data-slot-of={parent.uid} data-slot={slot.name}>
      <div className="branch-head">
        <span className="br-label">{label}</span>
        <span className="br-meta">
          {slotCardinalityLabel(slot)}
          {children.length > 0 ? ` · ${children.length}` : ''}
        </span>
      </div>
      <div className="branch-body">
        {ref && (
          <div className={`slot-ref${slot.slotKind === 'condition' ? ' cond' : ''}`}>
            <div className="sr-main">
              <div className="sr-title">调用方提供：{ref.name}</div>
              <div className="sr-meta">{slotCardinalityLabel(slot)}</div>
            </div>
            <span className="spacer" />
            <button
              type="button"
              className="mini"
              title="定位插槽"
              onClick={() => onSelectSymbol({ kind: 'slot', id: ref.name })}
            >
              <Icon name="locate" size={12} />
            </button>
            <button
              type="button"
              className="mini danger"
              title="移除插槽引用"
              onClick={() =>
                dispatch({ type: 'setSlotRef', nodeUid: parent.uid, slot: slot.name, name: null })
              }
            >
              <Icon name="close" size={11} />
            </button>
          </div>
        )}
        {children.map((child, index) => (
          <SentenceCard
            key={child.uid}
            node={child}
            index={index}
            total={children.length}
            holes={holes}
            slots={slots}
            onNewHole={onNewHole}
            onSelectSymbol={onSelectSymbol}
          />
        ))}
        <DropZone
          target={target}
          className="drop"
          disabled={false}
          title="拖入组件，或点击后在组件库添加"
          onActivate={() =>
            dispatch({
              type: 'setFocus',
              focus:
                slot.slotKind === 'condition'
                  ? { kind: 'conditionSlot', nodeUid: parent.uid, slot: slot.name }
                  : { kind: 'effectSlot', nodeUid: parent.uid, slot: slot.name },
            })
          }
        >
          {children.length === 0 && !ref ? '拖入组件到这里' : '＋'}
        </DropZone>
        {profile.allowSlotRef && slotRefs.length > 0 && (
          <select
            className="tge-input tge-select"
            value={ref?.name ?? ''}
            title="使用宏插槽"
            onChange={(event) =>
              dispatch({
                type: 'setSlotRef',
                nodeUid: parent.uid,
                slot: slot.name,
                name: event.target.value || null,
              })
            }
          >
            <option value="">不使用插槽</option>
            {slotRefs.map((name) => (
              <option key={name} value={name}>
                {slots.find((info) => info.slot.name === name)?.annotation ?? name}
              </option>
            ))}
          </select>
        )}
      </div>
    </div>
  );
}
