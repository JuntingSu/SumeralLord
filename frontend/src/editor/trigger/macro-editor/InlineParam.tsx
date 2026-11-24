// 句子内联参数：复用 ParamControl，并补上参数洞/值组件/插槽的绑定菜单。
import { useEffect, useRef, useState } from 'react';
import type { ParamDef, TypeId } from '@dl/shared';
import { componentsOf } from '@dl/shared';
import { createDefaultNode } from '../editor/model/defaults';
import { getParamAt } from '../editor/model/nodes';
import type { EditorNode, EditorParam } from '../editor/model/types';
import { defaultValueFor } from '../editor/model/param-types';
import { canFill } from '../registry/cascade';
import { useEditorUi } from '../editor/ui/context';
import { useDrag } from '../editor/ui/DragLayer';
import { ParamControl } from '../editor/ui/ParamControl';
import { Icon } from './Icon';
import { typeLabel } from './model/labels';
import { compatibleHoleNames, type HoleInfo, type SlotInfo } from './model/holes';

interface InlineParamProps {
  node: EditorNode;
  param: ParamDef;
  path: string;
  accepted: TypeId[];
  holes: HoleInfo[];
  slots: SlotInfo[];
  onNewHole: () => string;
  onSelectSymbol: (symbol: { kind: 'hole' | 'slot' | 'value'; id: string }) => void;
}

export function InlineParam({
  node,
  param,
  path,
  accepted,
  holes,
  slots,
  onNewHole,
  onSelectSymbol,
}: InlineParamProps) {
  const { dispatch, profile } = useEditorUi();
  const value = getParamAt(node, path);
  const [menu, setMenu] = useState<{ left: number; top: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const { end } = useDrag();

  const openMenu = (): void => {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = 290;
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    const top =
      rect.bottom + 260 > window.innerHeight ? Math.max(8, rect.top - 270) : rect.bottom + 6;
    setMenu({ left, top });
  };

  return (
    <span className="socket" data-socket>
      <span className="valwrap">
        <ParamControl
          node={node}
          param={param}
          value={value}
          path={path}
          accepted={accepted}
          profile={profile}
          focus={false}
          variant="inline"
          onChange={(next) => dispatch({ type: 'setParam', uid: node.uid, path, value: next })}
          onFocus={() => dispatch({ type: 'setFocus', focus: { kind: 'valueParam', nodeUid: node.uid, paramPath: path, accepted } })}
        />
      </span>
      <button
        ref={buttonRef}
        type="button"
        className="sm-menu"
        aria-label="填入参数或值组件"
        title="填入参数或值组件"
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => {
          event.stopPropagation();
          openMenu();
        }}
      >
        <Icon name="more" size={12} />
      </button>
      {menu && (
        <ParamMenu
          node={node}
          param={param}
          path={path}
          accepted={accepted}
          holes={holes}
          slots={slots}
          left={menu.left}
          top={menu.top}
          onNewHole={onNewHole}
          onSelectSymbol={onSelectSymbol}
          onClose={() => {
            setMenu(null);
            end();
          }}
        />
      )}
    </span>
  );
}

function ParamMenu({
  node,
  param,
  path,
  accepted,
  holes,
  slots,
  left,
  top,
  onNewHole,
  onSelectSymbol,
  onClose,
}: {
  node: EditorNode;
  param: ParamDef;
  path: string;
  accepted: TypeId[];
  holes: HoleInfo[];
  slots: SlotInfo[];
  left: number;
  top: number;
  onNewHole: () => string;
  onSelectSymbol: (symbol: { kind: 'hole' | 'slot' | 'value'; id: string }) => void;
  onClose: () => void;
}) {
  const { state, dispatch, mapView, profile } = useEditorUi();
  const value = getParamAt(node, path);
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onDown = (event: MouseEvent): void => {
      if (ref.current && !ref.current.contains(event.target as Node)) onClose();
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  const fallback = (): EditorParam => {
    if (param.patch) return { kind: 'modifier', modifier: 'unchanged' };
    return { kind: 'literal', type: accepted[0], value: defaultValueFor(accepted[0], mapView) };
  };

  const bindHole = (name: string): void => {
    dispatch({ type: 'setParam', uid: node.uid, path, value: { kind: 'hole', name } });
    onClose();
  };

  const newHole = (): void => {
    const name = onNewHole();
    bindHole(name);
  };

  const attach = (uid: string): void => {
    dispatch({ type: 'attachValue', nodeUid: node.uid, path, valueUid: uid });
    onClose();
  };

  const createValue = (op: string): void => {
    const def = componentsOf('value').find((entry) => entry.op === op);
    if (!def) return;
    const created = createDefaultNode(def, 'value', state.ids, {
      mapView,
      context: profile.context,
    });
    dispatch({
      type: 'insertNode',
      node: created.node,
      target: { kind: 'param', nodeUid: node.uid, path },
      values: created.values,
    });
    onClose();
  };

  const detach = (): void => {
    dispatch({ type: 'detachParam', nodeUid: node.uid, path, fallback: fallback() });
    onClose();
  };

  const compatibleValues = state.doc.values.filter((entry) => {
    if (entry.kind === 'macro') return false;
    const def = componentsOf('value').find((item) => item.op === entry.op);
    return !!def && canFill(def, accepted);
  });

  const newValueOps = componentsOf('value').filter(
    (def) => def.op !== 'ref_value' && profile.isOpAllowed('value', def.op) && canFill(def, accepted),
  );

  const currentHole = value?.kind === 'hole' ? value.name : null;
  const compatible = new Set(compatibleHoleNames(holes, accepted));
  const holeChoices = holes.filter((hole) => compatible.has(hole.name));

  return (
    <div
      ref={ref}
      className="pop mxe-param-pop"
      style={{ left, top }}
      role="dialog"
      onMouseDown={(event) => event.stopPropagation()}
    >
      <div className="pop-head">
        <span className="cn">参数 · {param.label ?? param.key}</span>
      </div>
      <div className="pop-scroll">
        <div className="pop-head">
          <span className="cn">绑定参数</span>
        </div>
        {holeChoices.length === 0 && <div className="pop-empty">还没有能填入此参数的参数洞。</div>}
        {holeChoices.map((hole) => (
          <button
            key={hole.name}
            type="button"
            className="pop-item"
            onClick={() => bindHole(hole.name)}
          >
            <span className="pi-main">{hole.name}</span>
            <span className="pi-meta">
              {hole.formal ? typeLabel(hole.type) : '游离'}
            </span>
            {currentHole === hole.name && <Icon name="check" size={11} />}
          </button>
        ))}
        <button type="button" className="pop-item" onClick={newHole}>
          <Icon name="plus" size={11} />
          <span className="pi-main">新建参数</span>
        </button>

        {slots.length > 0 && (
          <>
            <div className="pop-sep" />
            <div className="pop-head">
              <span className="cn">使用插槽</span>
            </div>
            {slots.map((info) => (
              <button
                key={info.slot.name}
                type="button"
                className="pop-item"
                onClick={() => {
                  dispatch({
                    type: 'setParam',
                    uid: node.uid,
                    path,
                    value: { kind: 'slotRef', name: info.slot.name },
                  });
                  onSelectSymbol({ kind: 'slot', id: info.slot.name });
                  onClose();
                }}
              >
                <span className="pi-main">{info.annotation}</span>
                <span className="pi-meta">{info.slot.slotKind === 'condition' ? '条件槽' : '效果槽'}</span>
              </button>
            ))}
          </>
        )}

        {compatibleValues.length > 0 && (
          <>
            <div className="pop-sep" />
            <div className="pop-head">
              <span className="cn">已存值组件</span>
            </div>
            {compatibleValues.map((entry) => (
              <button
                key={entry.uid}
                type="button"
                className="pop-item"
                onClick={() => attach(entry.uid)}
              >
                <span className="pi-main">{valueLabel(entry)}</span>
                <span className="pi-meta">引用</span>
              </button>
            ))}
          </>
        )}

        <div className="pop-sep" />
        <div className="pop-head">
          <span className="cn">新建值组件</span>
        </div>
        {newValueOps.map((def) => (
          <button key={def.op} type="button" className="pop-item" onClick={() => createValue(def.op)}>
            <span className="pi-main">{def.display.label}</span>
            <span className="pi-meta">{def.op}</span>
          </button>
        ))}
        {newValueOps.length === 0 && <div className="pop-empty">没有能填入此参数的值组件。</div>}

        {(value?.kind === 'hole' ||
          value?.kind === 'value' ||
          value?.kind === 'slotRef' ||
          value?.kind === 'modifier') && (
          <>
            <div className="pop-sep" />
            <button type="button" className="pop-item" onClick={detach}>
              <Icon name="close" size={11} />
              <span className="pi-main">改回固定值</span>
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function valueLabel(node: EditorNode): string {
  if (node.kind === 'macro') return `${node.macroId}@${node.version}`;
  const def = componentsOf('value').find((entry) => entry.op === node.op);
  return def?.display.label ?? node.op;
}
