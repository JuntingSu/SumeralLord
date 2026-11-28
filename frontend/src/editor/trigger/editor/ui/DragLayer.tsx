// HTML5 拖拽：payload 编解码、拖拽幽灵、drop zone 合法性。
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type ReactNode,
} from 'react';
import { canDrop, formatZone, type DragPayload, type DropTarget } from '../model/dnd';
import { focusForDropTarget, sameFocus } from '../model/focus';
import { useEditorUi } from './context';

const MIME = 'application/x-trigger-editor';

interface DragState {
  payload: DragPayload;
  label: string;
}

interface DragContextValue {
  drag: DragState | null;
  start(payload: DragPayload, label: string, event: DragEvent): void;
  end(): void;
}

const DragContext = createContext<DragContextValue | null>(null);

export function DragProvider({ children }: { children: ReactNode }) {
  const [drag, setDrag] = useState<DragState | null>(null);
  const [pos, setPos] = useState<{ x: number; y: number }>({ x: 0, y: 0 });

  useEffect(() => {
    if (!drag) return;
    const move = (event: globalThis.DragEvent) => setPos({ x: event.clientX, y: event.clientY });
    window.addEventListener('dragover', move);
    return () => window.removeEventListener('dragover', move);
  }, [drag]);

  const value: DragContextValue = {
    drag,
    start: (payload, label, event) => {
      event.dataTransfer.setData(MIME, JSON.stringify(payload));
      event.dataTransfer.setData('text/plain', label);
      event.dataTransfer.effectAllowed = 'move';
      setDrag({ payload, label });
    },
    end: () => setDrag(null),
  };

  return (
    <DragContext.Provider value={value}>
      {children}
      {drag && (
        <div className="tge-drag-ghost" style={{ left: pos.x + 12, top: pos.y + 12 }}>
          {drag.label}
        </div>
      )}
    </DragContext.Provider>
  );
}

export function useDrag(): DragContextValue {
  const value = useContext(DragContext);
  if (!value) throw new Error('useDrag 必须在 DragProvider 内使用');
  return value;
}

export function Draggable({
  payload,
  label,
  className,
  children,
  onClick,
  disabled = false,
  title,
  dataUid,
}: {
  payload: DragPayload;
  label: string;
  className?: string;
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  title?: string;
  dataUid?: string;
}) {
  const { start, end } = useDrag();
  return (
    <div
      className={className}
      data-uid={dataUid}
      draggable={!disabled}
      title={title}
      onClick={onClick}
      onDragStart={(event) => {
        if (disabled) {
          event.preventDefault();
          return;
        }
        start(payload, label, event);
      }}
      onDragEnd={end}
    >
      {children}
    </div>
  );
}

export function DropZone({
  target,
  className,
  children,
  onActivate,
  disabled = false,
  drops = true,
  title,
}: {
  target: DropTarget;
  className?: string;
  children?: ReactNode;
  onActivate?: () => void;
  disabled?: boolean;
  /** false：只渲染普通容器（弹窗内的临时参数槽用）。 */
  drops?: boolean;
  title?: string;
}) {
  const { drag, end } = useDrag();
  const { state, dispatch, profile } = useEditorUi();
  const [over, setOver] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  const allowed =
    !!drag &&
    !disabled &&
    drops &&
    canDrop(drag.payload, target, {
      doc: state.doc,
      macros: state.doc.macros,
      allowMacros: profile.allowMacros,
    });

  // 点选的插入位：蓝色虚线提示“新组件会加到这里”。值参数有自己的焦点描边；
  // 条件区根位置在已有条件时 + 会改落游离区，所以不再高亮。
  const insertTarget =
    target.kind === 'conditionRoot'
      ? !(state.doc.condition || state.doc.conditionSlot)
      : target.kind === 'conditionSlot' || target.kind === 'effectGap' || target.kind === 'effectSlot';
  const focused = !disabled && drops && insertTarget && sameFocus(state.focus, focusForDropTarget(target));

  const classes = [
    className,
    focused ? 'tge-insert-focus' : '',
    over && allowed ? 'tge-drop-on' : '',
    drag && !allowed ? 'tge-drop-blocked' : '',
    disabled ? 'tge-disabled' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      ref={ref}
      className={classes}
      data-zone={formatZone(target)}
      title={title}
      onClick={(event) => {
        event.stopPropagation();
        onActivate?.();
      }}
      onDragOver={(event) => {
        if (!allowed) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        if (!over) setOver(true);
      }}
      onDragLeave={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        setOver(false);
      }}
      onDrop={(event) => {
        if (!allowed || !drag) return;
        event.preventDefault();
        event.stopPropagation();
        dispatch({ type: 'drop', payload: drag.payload, target });
        end();
        setOver(false);
      }}
    >
      {children}
    </div>
  );
}
