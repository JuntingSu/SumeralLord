// 组件卡片：条件/效果/游离/值统一渲染；句子由 display.template 驱动，label 只在 hover 出现。
import type { ComponentFamily, ParamDef, SlotDef } from '@dl/shared';
import { deriveMacroHoles } from '@dl/shared';
import { familyOf, isMacroNode, nodeDef } from '../model/nodes';
import type { EditorFocus, EditorNode } from '../model/types';
import { Draggable } from './DragLayer';
import { Sentence } from './Sentence';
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
  const { state, dispatch, readOnly } = useEditorUi();
  const issues = useNodeIssues(node.uid);
  const errorCount = issues.filter((issue) => issue.severity === 'error').length;
  const macro = isMacroNode(node)
    ? state.doc.macros.find((entry) => entry.id === node.macroId && entry.version === node.version)
    : undefined;
  const def = nodeDef(node);
  const family: ComponentFamily = familyOf(node, state.doc.macros);
  const inValues = !isMacroNode(node) && state.doc.values.some((entry) => entry.uid === node.uid);
  const focusId = isFocusWithin(focusTarget, node.uid);
  /** 右侧角标：值引用 cid / 宏版本 / 错误数；没有内容时不占列。 */
  const showMeta = isMacroNode(node) || !!node.cid || errorCount > 0;

  const title = isMacroNode(node)
    ? macro
      ? macro.display.label
      : `宏 ${node.macroId}@${node.version}`
    : def?.display.label ?? node.op;

  const display = isMacroNode(node)
    ? macro && macro.kind !== 'trigger'
      ? macro.display
      : undefined
    : def?.display;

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
      title={isMacroNode(node) ? title : `${title}（${node.op}）`}
    >
      {/* 操作条与句子同排：拖动 / 复制 / 删除在最左，正文紧跟其后，换行后仍与首行文本左对齐。 */}
      <span className="tge-card-rail">
        <span className="tge-drag-handle" aria-hidden>
          ⠿
        </span>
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

      <Sentence
        node={node}
        display={display}
        params={params}
        slots={slots}
        focus={focusId}
        allowRemove={allowRemove}
        fallback={isMacroNode(node) ? `宏 ${node.macroId}@${node.version}` : node.op}
      />

      {showMeta ? (
        <span className="tge-card-meta">
          {!isMacroNode(node) && node.cid && <span className="tge-cid">{node.cid}</span>}
          {isMacroNode(node) && <span className="tge-macro-badge">{`${node.macroId}@${node.version}`}</span>}
          {errorCount > 0 && <span className="tge-error-count">{errorCount}</span>}
        </span>
      ) : null}
    </Draggable>
  );
}

function isFocusWithin(focus: EditorFocus, uid: string): boolean {
  if (!focus) return false;
  if (focus.kind === 'valueParam') return focus.nodeUid === uid;
  if (focus.kind === 'conditionSlot' || focus.kind === 'effectSlot') return focus.nodeUid === uid;
  return false;
}
