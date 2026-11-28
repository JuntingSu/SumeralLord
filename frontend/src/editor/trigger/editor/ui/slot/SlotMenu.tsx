// 参数槽的"…"菜单：所有 picker + 所有可用值组件 + 宏参数洞/槽引用。
// 入口不随值组件绑定而消失；选择后直接写入参数。
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { isComponentNode } from '../../model/nodes';
import { defaultContextOf } from '../../model/param-types';
import type { ComponentDef, TypeId } from '@dl/shared';
import type { EditorNode, EditorParam } from '../../model/types';
import type { EditorProfile } from '../../model/profile';
import type { EditorState } from '../../state/editor-reducer';
import {
  acceptsType,
  componentsOf,
  getTypeDef,
  intersectTypes,
  statePathArgDefaults,
  statePathOptions,
  statePathValueType,
} from '@dl/shared';
import { createDefaultNode } from '../../model/defaults';
import { canFill } from '../../../registry/cascade';
import { resolvePickers } from '../../pickers/registry';
import { useEditorUi } from '../context';
import type { SlotModel } from './model';
import { slotDefaultValue, wildcardElementOf, wildcardElements } from './model';
import { buildPickerEnv } from './env';

export interface SlotMenuQuery {
  state: EditorState;
  profile: EditorProfile;
  holeOptions?: string[];
  holeTypes?: Record<string, string[]>;
  slotRefs: string[];
}

export interface SlotMenuContent {
  env: ReturnType<typeof buildPickerEnv>;
  pickers: ReturnType<typeof resolvePickers>;
  components: ComponentDef[];
  stored: EditorNode[];
  holes: string[];
  slots: string[];
  wildcards: TypeId[];
}

/** 参数 "…" 菜单的全部内容；按钮与菜单共用，避免出现"打开后空无一物"。 */
export function slotMenuContent(
  slot: SlotModel,
  value: EditorParam | undefined,
  allowComponents: boolean,
  query: SlotMenuQuery,
): SlotMenuContent {
  const current = value?.kind === 'literal' ? value.value : undefined;
  const env = buildPickerEnv(slot, current, query.profile.pickers);
  const pickers = slot.typeId ? resolvePickers(env).filter((picker) => !!picker.run) : [];
  const components =
    allowComponents && slot.typeId
      ? componentsOf('value').filter(
          (def) =>
            def.op !== 'ref_value' &&
            query.profile.isOpAllowed('value', def.op) &&
            canFill(def, slot.accepted, { types: {} }),
        )
      : [];
  const stored =
    allowComponents && slot.typeId
      ? query.state.doc.values.filter((entry) => {
          if (entry.kind === 'macro') return false;
          const def = componentsOf('value').find((item) => item.op === entry.op);
          return (
            !!def && query.profile.isOpAllowed('value', def.op) && canFill(def, slot.accepted, { types: {} })
          );
        })
      : [];
  const holes =
    allowComponents && query.profile.allowHole
      ? (query.holeOptions ?? []).filter((name) => {
          const types = query.holeTypes?.[name];
          if (!types || types.length === 0 || slot.accepted.length === 0) return true;
          return types.some((left2) =>
            slot.accepted.some((right) => intersectTypes(left2, right) !== undefined),
          );
        })
      : [];
  const slots = allowComponents && query.profile.allowSlotRef ? query.slotRefs : [];
  const wildcards = wildcardElements(slot.accepted);
  return { env, pickers, components, stored, holes, slots, wildcards };
}

export function hasSlotMenuContent(
  slot: SlotModel,
  value: EditorParam | undefined,
  allowComponents: boolean,
  query: SlotMenuQuery,
): boolean {
  const content = slotMenuContent(slot, value, allowComponents, query);
  return (
    content.pickers.length > 0 ||
    content.components.length > 0 ||
    content.stored.length > 0 ||
    content.holes.length > 0 ||
    content.slots.length > 0 ||
    content.wildcards.length > 0
  );
}

export interface SlotMenuProps {
  slot: SlotModel;
  value: EditorParam | undefined;
  /** "…" 按钮：菜单以它为锚，按自身真实尺寸决定贴下方还是翻到上方。 */
  anchor: HTMLElement;
  /** 列表元素等位置不允许绑定值组件/参数洞。 */
  allowComponents?: boolean;
  onChange(next: EditorParam): void;
  onClose(): void;
}

/** 菜单与"…"之间的间隙。 */
const MENU_GAP = 4;
/** 菜单与视口边缘的最小留白。 */
const MENU_MARGIN = 8;

export interface SlotMenuRect {
  left: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}

/**
 * "…"菜单落位：默认贴在按钮下方；下方放不下就翻到上方；两侧越界则平移回视口内。
 * 高度必须用菜单真实尺寸——早先按固定 300px 估算，短菜单会离按钮很远。
 */
export function placeSlotMenu(
  anchor: Pick<SlotMenuRect, 'left' | 'top' | 'bottom'>,
  size: Pick<SlotMenuRect, 'width' | 'height'>,
  viewport: Pick<SlotMenuRect, 'width' | 'height'>,
  gap = MENU_GAP,
  margin = MENU_MARGIN,
): { left: number; top: number } {
  let left = anchor.left;
  if (left + size.width > viewport.width - margin) left = viewport.width - margin - size.width;
  left = Math.max(margin, left);

  let top = anchor.bottom + gap;
  if (top + size.height > viewport.height - margin) {
    const above = anchor.top - size.height - gap;
    top = above >= margin ? above : Math.max(margin, viewport.height - margin - size.height);
  }
  return { left, top };
}

export function SlotMenu({
  slot,
  value,
  anchor,
  allowComponents = true,
  onChange,
  onClose,
}: SlotMenuProps) {
  const { state, dispatch, profile, mapView, holeOptions, holeTypes, slotRefs, slotLabels, createHole } =
    useEditorUi();
  const ref = useRef<HTMLDivElement | null>(null);
  // 位置由菜单自身尺寸决定（高度随内容变化），先隐藏渲染，量完再落位；渲染后同步定位，不会闪烁。
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    const place = (): void => {
      const box = ref.current;
      if (!box) return;
      const a = anchor.getBoundingClientRect();
      const b = box.getBoundingClientRect();
      const next = placeSlotMenu(
        { left: a.left, top: a.top, bottom: a.bottom },
        { width: b.width, height: b.height },
        { width: window.innerWidth, height: window.innerHeight },
      );
      setPos((current) =>
        current && current.left === next.left && current.top === next.top ? current : next,
      );
    };
    place();
    // 面板滚动/窗口缩放时保持贴着按钮。
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  }, [anchor]);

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

  const { env, pickers, components, stored, holes, slots, wildcards } = slotMenuContent(
    slot,
    value,
    allowComponents,
    { state, profile, holeOptions, holeTypes, slotRefs },
  );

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
    // 状态值的输出类型由路径决定：绑定到槽位时先挑一条能被该槽接受的路径。
    if (op === 'state_value' && slot.accepted.length > 0 && isComponentNode(created.node)) {
      const fit = statePathOptions().find((option) => {
        const type = statePathValueType(String(option.value));
        return type ? slot.accepted.some((target) => acceptsType(type, [target])) : false;
      });
      if (fit) {
        created.node.params.path = { kind: 'literal', type: 'statePath', value: fit.value };
        const args = statePathArgDefaults(String(fit.value), defaultContextOf(profile.context, mapView));
        if (args) {
          created.node.params.args = {
            kind: 'args',
            fields: args as unknown as Record<string, EditorParam>,
          };
        }
        else delete created.node.params.args;
      }
    }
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

  const currentWildcard = wildcardElementOf(slot.typeId);

  return (
    <div
      ref={ref}
      className="tge-slot-menu"
      style={pos ? { left: pos.left, top: pos.top } : { left: 0, top: 0, visibility: 'hidden' }}
      role="dialog"
      onMouseDown={(event) => event.stopPropagation()}
    >
      <div className="tge-slot-menu-head">
        参数 · {slot.param.label ?? slot.param.key}
        <span className="tge-slot-menu-type">{slot.typeLabel}</span>
      </div>

      {wildcards.length > 0 && (
        <>
          <div className="tge-slot-menu-group">取值方式</div>
          {currentWildcard === undefined &&
            wildcards.map((element) => (
              <button
                key={element}
                type="button"
                className="tge-slot-menu-item"
                onClick={() => {
                  onChange({ kind: 'literal', type: `Any<${element}>`, value: null });
                  onClose();
                }}
              >
                <span className="tge-slot-menu-label">任意{getTypeDef(element)?.label ?? element}</span>
                <span className="tge-slot-menu-hint">通配</span>
              </button>
            ))}
          {currentWildcard !== undefined && (
            <button
              type="button"
              className="tge-slot-menu-item"
              onClick={() => {
                onChange({
                  kind: 'literal',
                  type: currentWildcard,
                  value: slotDefaultValue(currentWildcard, slot.context, mapView),
                });
                onClose();
              }}
            >
              <span className="tge-slot-menu-label">指定具体值</span>
              <span className="tge-slot-menu-hint">{getTypeDef(currentWildcard)?.label ?? currentWildcard}</span>
            </button>
          )}
        </>
      )}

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

      {pickers.length === 0 &&
        components.length === 0 &&
        stored.length === 0 &&
        holes.length === 0 &&
        slots.length === 0 &&
        wildcards.length === 0 && (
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
