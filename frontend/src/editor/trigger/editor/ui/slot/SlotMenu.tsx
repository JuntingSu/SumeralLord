// 参数槽的"…"菜单：所有 picker + 所有可用值组件 + 宏参数洞/槽引用。
// 入口不随值组件绑定而消失；选择后直接写入参数。
import { useEffect, useRef } from 'react';
import type { EditorParam } from '../../model/types';
import { componentsOf, intersectTypes } from '@dl/shared';
import { createDefaultNode } from '../../model/defaults';
import { canFill } from '../../../registry/cascade';
import { resolvePickers } from '../../pickers/registry';
import { useEditorUi } from '../context';
import type { SlotModel } from './model';
import { slotDefaultValue } from './model';
import { buildPickerEnv } from './env';

export interface SlotMenuProps {
  slot: SlotModel;
  value: EditorParam | undefined;
  left: number;
  top: number;
  /** 列表元素等位置不允许绑定值组件/参数洞。 */
  allowComponents?: boolean;
  onChange(next: EditorParam): void;
  onClose(): void;
}

export function SlotMenu({
  slot,
  value,
  left,
  top,
  allowComponents = true,
  onChange,
  onClose,
}: SlotMenuProps) {
  const { state, dispatch, profile, mapView, holeOptions, holeTypes, slotRefs, slotLabels, createHole } =
    useEditorUi();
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

  const current = value?.kind === 'literal' ? value.value : undefined;
  const env = buildPickerEnv(slot, current, profile.pickers);
  const pickers = slot.typeId ? resolvePickers(env).filter((picker) => !!picker.run) : [];

  const components = allowComponents && slot.typeId
    ? componentsOf('value').filter(
        (def) =>
          def.op !== 'ref_value' &&
          profile.isOpAllowed('value', def.op) &&
          canFill(def, slot.accepted, { types: {} }),
      )
    : [];
  const stored = allowComponents && slot.typeId
    ? state.doc.values.filter((entry) => {
        if (entry.kind === 'macro') return false;
        const def = componentsOf('value').find((item) => item.op === entry.op);
        return !!def && profile.isOpAllowed('value', def.op) && canFill(def, slot.accepted, { types: {} });
      })
    : [];

  const holes =
    allowComponents && profile.allowHole
      ? (holeOptions ?? []).filter((name) => {
          const types = holeTypes?.[name];
          if (!types || types.length === 0 || slot.accepted.length === 0) return true;
          return types.some((left2) =>
            slot.accepted.some((right) => intersectTypes(left2, right) !== undefined),
          );
        })
      : [];

  const slots = allowComponents && profile.allowSlotRef ? slotRefs : [];

  const pick = (id: string): void => {
    const picker = pickers.find((entry) => entry.id === id);
    if (!picker?.run || !slot.typeId) return;
    onClose();
    void picker.run(env).then((next) => {
      if (next === null) return;
      onChange({ kind: 'literal', type: slot.typeId, value: next });
    });
  };

  const attach = (uid: string): void => {
    dispatch({ type: 'attachValue', nodeUid: slot.node.uid, path: slot.path, valueUid: uid });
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
      target: { kind: 'param', nodeUid: slot.node.uid, path: slot.path },
      values: created.values,
    });
    onClose();
  };

  const bindHole = (name: string): void => {
    onChange({ kind: 'hole', name });
    onClose();
  };

  const newHole = (): void => {
    if (!createHole) return;
    bindHole(createHole());
  };

  const detach = (): void => {
    if (slot.param.patch) {
      onChange({ kind: 'modifier', modifier: 'unchanged' });
    } else {
      onChange({
        kind: 'literal',
        type: slot.typeId,
        value: slotDefaultValue(slot.typeId, slot.context, mapView),
      });
    }
    onClose();
  };

  const bound = value?.kind === 'value' || value?.kind === 'hole' || value?.kind === 'slotRef';

  return (
    <div
      ref={ref}
      className="tge-slot-menu"
      style={{ left, top }}
      role="dialog"
      onMouseDown={(event) => event.stopPropagation()}
    >
      <div className="tge-slot-menu-head">
        参数 · {slot.param.label ?? slot.param.key}
        <span className="tge-slot-menu-type">{slot.typeLabel}</span>
      </div>

      {pickers.length > 0 && (
        <>
          <div className="tge-slot-menu-group">输入方式</div>
          {pickers.map((picker) => (
            <button key={picker.id} type="button" className="tge-slot-menu-item" onClick={() => pick(picker.id)}>
              <span className="tge-slot-menu-label">{picker.label}</span>
              {picker.hint && <span className="tge-slot-menu-hint">{picker.hint}</span>}
            </button>
          ))}
        </>
      )}

      {holes.length > 0 && (
        <>
          <div className="tge-slot-menu-group">绑定参数</div>
          {holes.map((name) => (
            <button key={name} type="button" className="tge-slot-menu-item" onClick={() => bindHole(name)}>
              <span className="tge-slot-menu-label">{name}</span>
            </button>
          ))}
        </>
      )}
      {allowComponents && profile.allowHole && createHole && (
        <button type="button" className="tge-slot-menu-item" onClick={newHole}>
          <span className="tge-slot-menu-label">新建参数洞</span>
        </button>
      )}

      {slots.length > 0 && (
        <>
          <div className="tge-slot-menu-group">使用插槽</div>
          {slots.map((name) => (
            <button
              key={name}
              type="button"
              className="tge-slot-menu-item"
              onClick={() => {
                onChange({ kind: 'slotRef', name });
                onClose();
              }}
            >
              <span className="tge-slot-menu-label">{slotLabels?.[name] ?? name}</span>
            </button>
          ))}
        </>
      )}

      {stored.length > 0 && (
        <>
          <div className="tge-slot-menu-group">已存值组件</div>
          {stored.map((entry) => (
            <button key={entry.uid} type="button" className="tge-slot-menu-item" onClick={() => attach(entry.uid)}>
              <span className="tge-slot-menu-label">{storedLabel(entry)}</span>
              <span className="tge-slot-menu-hint">引用</span>
            </button>
          ))}
        </>
      )}

      {components.length > 0 && (
        <>
          <div className="tge-slot-menu-group">新建值组件</div>
          {components.map((def) => (
            <button key={def.op} type="button" className="tge-slot-menu-item" onClick={() => createValue(def.op)}>
              <span className="tge-slot-menu-label">{def.display.label}</span>
              <span className="tge-slot-menu-hint">{def.op}</span>
            </button>
          ))}
        </>
      )}

      {bound && (
        <>
          <div className="tge-slot-menu-sep" />
          <button type="button" className="tge-slot-menu-item" onClick={detach}>
            <span className="tge-slot-menu-label">改回固定值</span>
          </button>
        </>
      )}

      {pickers.length === 0 && components.length === 0 && stored.length === 0 && holes.length === 0 && slots.length === 0 && (
        <div className="tge-slot-menu-empty">没有可用的输入方式。</div>
      )}
    </div>
  );
}

function storedLabel(node: SlotModel['node']): string {
  if (node.kind === 'macro') return `${node.macroId}@${node.version}`;
  const def = componentsOf('value').find((entry) => entry.op === node.op);
  return def?.display.label ?? node.op;
}
