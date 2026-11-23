// 组件卡片：条件/效果/游离/值统一渲染；标题 + 参数 + slot。
import type { ComponentFamily, ParamDef, SlotDef } from '@dl/shared';
import { deriveMacroHoles } from '@dl/shared';
import { acceptedTypesFor } from '../model/param-types';
import { familyOf, isMacroNode, nodeDef } from '../model/nodes';
import { displayText } from '../model/summary';
import type { EditorFocus, EditorNode } from '../model/types';
import { Draggable } from './DragLayer';
import { ParamControl } from './ParamControl';
import { SlotEditor } from './SlotEditor';
import { useEditorUi, useNodeIssues } from './context';

export interface ComponentCardProps {
  node: EditorNode;
  dragSource: 'free' | 'condition' | 'effects' | 'slot';
  focusTarget: EditorFocus;
  allowRemove?: boolean;
}

export function ComponentCard({
  node,
  dragSource,
  focusTarget,
  allowRemove = true,
}: ComponentCardProps) {
  const { state, dispatch, mapView, profile, readOnly } = useEditorUi();
  const issues = useNodeIssues(node.uid);
  const errorCount = issues.filter((issue) => issue.severity === 'error').length;
  const macro = isMacroNode(node)
    ? state.doc.macros.find((entry) => entry.id === node.macroId && entry.version === node.version)
    : undefined;
  const def = nodeDef(node);
  const family: ComponentFamily = familyOf(node, state.doc.macros);
  const inValues = !isMacroNode(node) && state.doc.values.some((entry) => entry.uid === node.uid);
  const focusId = isFocusWithin(focusTarget, node.uid);

  const title = isMacroNode(node)
    ? macro
      ? macro.display.label
      : `宏 ${node.macroId}@${node.version}`
    : def?.display.label ?? node.op;

  const params: ParamDef[] = isMacroNode(node)
    ? macro
      ? deriveMacroHoles(macro).holes.map((hole): ParamDef => {
          const fallback = macro.holeDefaults?.[hole.name] ?? hole.types[0];
          return {
            key: hole.name,
            label: hole.name,
            type: {
              kind: 'static',
              accepted: hole.types,
              ...(hole.types.length > 1 && fallback ? { defaultType: fallback } : {}),
            },
          };
        })
      : []
    : (def?.params ?? []).filter((param) => !param.dynamicGroup);

  const slots: SlotDef[] = isMacroNode(node) ? macro?.slots ?? [] : def?.slots ?? [];

  const payload = inValues
    ? ({ kind: 'value', uid: node.uid } as const)
    : ({ kind: 'node', uid: node.uid, family, source: dragSource } as const);

  return (
    <Draggable
      payload={payload}
      label={title}
      disabled={readOnly}
      className={`tge-card${errorCount > 0 ? ' tge-error' : ''}${focusId ? ' tge-focus' : ''}${
        isMacroNode(node) ? ' tge-card-macro' : ''
      }`}
      dataUid={node.uid}
      onClick={() => dispatch({ type: 'setFocus', focus: focusTarget })}
      title={displayText(state.doc, node)}
    >
      <div className="tge-card-head">
        <span className="tge-drag-handle" aria-hidden>
          ⠿
        </span>
        <span className="tge-card-title">{title}</span>
        {!isMacroNode(node) && node.cid && <span className="tge-cid">{node.cid}</span>}
        {isMacroNode(node) && <span className="tge-macro-badge">{`${node.macroId}@${node.version}`}</span>}
        {errorCount > 0 && <span className="tge-error-count">{errorCount}</span>}
        <span className="tge-card-actions">
          <button
            type="button"
            className="tge-mini"
            title="复制"
            disabled={readOnly}
            onClick={(event) => {
              event.stopPropagation();
              dispatch({ type: 'copyNode', uid: node.uid });
            }}
          >
            ⧉
          </button>
          {allowRemove && (
            <button
              type="button"
              className="tge-mini"
              title="删除"
              disabled={readOnly}
              onClick={(event) => {
                event.stopPropagation();
                dispatch({ type: 'removeNode', uid: node.uid });
              }}
            >
              ×
            </button>
          )}
        </span>
      </div>

      <div className="tge-params">
        {params.map((param) => {
          const path = param.patch ? `patch.${param.key}` : param.key;
          const value = param.patch
            ? node.params.patch?.kind === 'patch'
              ? node.params.patch.fields[param.key]
              : undefined
            : node.params[param.key];
          return (
            <ParamControl
              key={param.key}
              node={node}
              param={param}
              value={value}
              path={path}
              accepted={acceptedTypesFor(node, param, mapView)}
              profile={profile}
              focus={focusId}
              disabled={readOnly}
              onChange={(next) => dispatch({ type: 'setParam', uid: node.uid, path, value: next })}
              onFocus={() =>
                dispatch({
                  type: 'setFocus',
                  focus: {
                    kind: 'valueParam',
                    nodeUid: node.uid,
                    paramPath: path,
                    accepted: acceptedTypesFor(node, param, mapView),
                  },
                })
              }
            />
          );
        })}
      </div>

      {slots.map((slot) => (
        <SlotEditor
          key={slot.name}
          parent={node}
          slot={slot}
          allowRemove={allowRemove}
        />
      ))}
    </Draggable>
  );
}

function isFocusWithin(focus: EditorFocus, uid: string): boolean {
  if (!focus) return false;
  if (focus.kind === 'valueParam') return focus.nodeUid === uid;
  if (focus.kind === 'conditionSlot' || focus.kind === 'effectSlot') return focus.nodeUid === uid;
  return false;
}
