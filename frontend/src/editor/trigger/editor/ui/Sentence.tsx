// 卡片句子：display.template 直接驱动正文；参数位复用内联 ParamSlot，slot 就地展开。
// 兜底：模板没引用到的参数（老 op / 宏）以"标签 + 控件"行补在句末，避免句子化后参数失联。
import type {
  ComponentDef,
  ComponentDisplay,
  DisplaySegment,
  ParamDef,
  ParamValue,
  SlotDef,
} from '@dl/shared';
import { flattenParamValues, isParamActive } from '@dl/shared';
import type { ReactNode } from 'react';
import { acceptedTypesFor } from '../model/param-types';
import { getParamAt } from '../model/nodes';
import { isFirstLiteralUse } from '../model/first-use';
import type { EditorNode } from '../model/types';
import { SlotEditor } from './SlotEditor';
import { ParamSlot } from './slot/ParamSlot';
import { useEditorUi } from './context';

export interface SentenceProps {
  node: EditorNode;
  /** 内置组件取 def.display；宏节点取 macro.display */
  display: ComponentDisplay | undefined;
  params: ParamDef[];
  slots: SlotDef[];
  /** 卡片处于焦点（参数槽描边） */
  focus: boolean;
  allowRemove: boolean;
  /** 没有 display（宏缺失）时的占位文本 */
  fallback: string;
}

export function Sentence({
  node,
  display,
  params,
  slots,
  focus,
  allowRemove,
  fallback,
}: SentenceProps) {
  const { state, dispatch, profile, readOnly, textIdsBefore } = useEditorUi();

  if (!display) return <span className="tge-sentence-text">{fallback}</span>;

  const renderedSlots = collectSlotNames(display.template);
  const displayedParams = collectParamKeys(display.template);
  const flat = flattenParamValues(node.params as unknown as Record<string, ParamValue>);
  const defLike = { params } as unknown as ComponentDef;
  const active = (param: ParamDef): boolean => isParamActive(param, defLike, flat);

  const renderParam = (key: string, path: string): ReactNode => {
    const param = params.find((entry) => entry.key === key);
    if (!param) return <span className="tge-sentence-bad">未知参数 {key}</span>;
    if (!active(param)) return null;
    const accepted = acceptedTypesFor(node, param);
    return (
      <ParamSlot
        key={path}
        node={node}
        param={param}
        value={getParamAt(node, path)}
        path={path}
        accepted={accepted}
        profile={profile}
        focus={focus}
        disabled={readOnly}
        variant="inline"
        onChange={(next) => dispatch({ type: 'setParam', uid: node.uid, path, value: next })}
        onFocus={() =>
          dispatch({
            type: 'setFocus',
            focus: { kind: 'valueParam', nodeUid: node.uid, paramPath: path, accepted },
          })
        }
      />
    );
  };

  const renderSegment = (segment: DisplaySegment, key: string): ReactNode => {
    switch (segment.kind) {
      case 'text':
        return (
          <span className="tge-sentence-text" key={key}>
            {segment.text}
          </span>
        );
      case 'group':
        return (
          <div className="tge-sentence-group" key={key}>
            {segment.segments.map((inner, index) => renderSegment(inner, `${key}.${index}`))}
          </div>
        );
      case 'firstUse':
        // 同一 id 只在首次出现处展示"定义内容"，其余是引用。
        return isFirstLiteralUse(state.doc, node, segment.key, textIdsBefore) ? (
          <span key={key}>
            {segment.segments.map((inner, index) => renderSegment(inner, `${key}.${index}`))}
          </span>
        ) : null;
      case 'param':
      case 'list': {
        const param = params.find((entry) => entry.key === segment.key);
        if (!param) return <span className="tge-sentence-bad" key={key}>未知参数 {segment.key}</span>;
        return renderParam(segment.key, param.patch ? `patch.${param.key}` : param.key);
      }
      case 'patch': {
        const keys = segment.keys ?? params.filter((param) => param.patch).map((param) => param.key);
        if (keys.length === 0) return null;
        return (
          <span className="tge-patch-inline" key={key}>
            {keys.map((patchKey) => {
              const param = params.find((entry) => entry.key === patchKey);
              if (!param || !active(param)) return null;
              return (
                <span className="tge-patch-item" key={patchKey}>
                  <span className="tge-patch-key">{param.label ?? param.key}</span>
                  {renderParam(patchKey, `patch.${patchKey}`)}
                </span>
              );
            })}
          </span>
        );
      }
      case 'slot': {
        const slot = slots.find((entry) => entry.name === segment.name);
        if (!slot) return <span className="tge-sentence-bad" key={key}>未知槽位 {segment.name}</span>;
        return (
          <SlotEditor key={key} parent={node} slot={slot} allowRemove={allowRemove} />
        );
      }
    }
  };

  const restSlots = slots.filter((slot) => !renderedSlots.has(slot.name));
  const leftover = params.filter(
    (param) => !displayedParams.has(param.key) && !param.patch && active(param),
  );

  return (
    <div className="tge-sentence-wrap">
      <div className="tge-sentence">
        {display.template.map((segment, index) => renderSegment(segment, `s${index}`))}
        {restSlots.map((slot) => (
          <SlotEditor key={`slot-${slot.name}`} parent={node} slot={slot} allowRemove={allowRemove} />
        ))}
      </div>
      {leftover.length > 0 && (
        <div className="tge-sentence-extra">
          {leftover.map((param) => (
            <ParamRow key={param.key} node={node} param={param} focus={focus} />
          ))}
        </div>
      )}
    </div>
  );
}

/** 模板未引用的参数：常驻标签 + 标准参数槽（与旧卡片行等价）。 */
function ParamRow({
  node,
  param,
  focus,
}: {
  node: EditorNode;
  param: ParamDef;
  focus: boolean;
}) {
  const { dispatch, profile, readOnly } = useEditorUi();
  const accepted = acceptedTypesFor(node, param);
  return (
    <span className="tge-param-row">
      <span className="tge-param-label">{param.label ?? param.key}</span>
      <ParamSlot
        node={node}
        param={param}
        value={getParamAt(node, param.key)}
        path={param.key}
        accepted={accepted}
        profile={profile}
        focus={focus}
        disabled={readOnly}
        onChange={(next) => dispatch({ type: 'setParam', uid: node.uid, path: param.key, value: next })}
        onFocus={() =>
          dispatch({
            type: 'setFocus',
            focus: { kind: 'valueParam', nodeUid: node.uid, paramPath: param.key, accepted },
          })
        }
      />
    </span>
  );
}

/** 模板里已经就地渲染的 slot 名（含 group 嵌套），剩下的才补在句末。 */
function collectSlotNames(segments: readonly DisplaySegment[], into = new Set<string>()): Set<string> {
  for (const segment of segments) {
    if (segment.kind === 'slot') into.add(segment.name);
    else if (segment.kind === 'group' || segment.kind === 'firstUse') {
      collectSlotNames(segment.segments, into);
    }
  }
  return into;
}

/** 模板引用到的参数 key（param/list/patch）。 */
function collectParamKeys(segments: readonly DisplaySegment[], into = new Set<string>()): Set<string> {
  for (const segment of segments) {
    if (segment.kind === 'param' || segment.kind === 'list') into.add(segment.key);
    else if (segment.kind === 'patch') (segment.keys ?? []).forEach((key) => into.add(key));
    else if (segment.kind === 'group' || segment.kind === 'firstUse') {
      collectParamKeys(segment.segments, into);
    }
  }
  return into;
}
