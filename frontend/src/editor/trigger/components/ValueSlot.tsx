// React 内联值组件槽：摘要 chip + 内联删除 + 拖入游离值；配置复用老版 openConfig。
import type { DragEvent, ReactNode } from 'react';
import * as ValueModel from '../../legacy/trigger-value-model';
import type { BoolEditorOwner } from '../workspace-store';
import { useWorkspace, useWorkspaceStore } from '../workspace-context';
import {
  openLegacyValueConfig,
  valueEditorData,
  type OpenLegacyValueConfigOptions,
} from './valueEditorBridge';
import { ValueCompText } from './ValueCompText';
import {
  VALUE_REF_MIME,
  beginValueDrag,
  consumeValueDrag,
  endValueDrag,
  readValueDrag,
} from './valueDrag';

export interface ValueSlotProps {
  value: Record<string, unknown> | undefined;
  kind: string;
  literal: ReactNode;
  allowAny?: boolean;
  allowList?: boolean;
  allowed?: string[] | null;
  depth?: number;
  freeKindFilter?: boolean;
  listKindChoices?: Array<[string, string]>;
  literalArgs?: boolean;
  /** 值组件所属的参数槽；bool 值组件配置需要它 */
  owner?: BoolEditorOwner;
  onChange: (comp: Record<string, unknown> | undefined) => void;
}

export function ValueSlot({
  value,
  kind,
  literal,
  allowAny = false,
  allowList = false,
  allowed = null,
  depth = 0,
  freeKindFilter,
  listKindChoices,
  literalArgs,
  owner,
  onChange,
}: ValueSlotProps) {
  const store = useWorkspaceStore();
  const setHint = useWorkspace((s) => s.setHint);

  const configure = (comp: Record<string, unknown>): void => {
    const mode = ValueModel.modeOf(comp);
    if (mode === 'boolRef' || mode === 'boolCond') {
      if (!owner) {
        setHint('请在参数槽中配置布尔值组件', true);
        return;
      }
      store.getState().openBoolEditor(owner, comp);
      return;
    }
    // 「任意」/「参数」无可配置内容：点击不展开弹窗
    if (mode === 'any' || mode === 'param') return;
    const opts: OpenLegacyValueConfigOptions = {
      value: comp,
      kind,
      allowAny,
      allowList,
      allowed,
      depth,
      freeKindFilter,
      listKindChoices,
      literalArgs,
      onCommit: onChange,
    };
    openLegacyValueConfig(opts);
  };

  const takeAt = (index: number): void => {
    const workspace = store.getState();
    const comp = workspace.freeValues[index] as Record<string, unknown> | undefined;
    if (!comp) return;
    const data = valueEditorData();
    if (!ValueModel.canUse(comp, kind, { depth, allowAny, allowList, allowed }, data)) {
      setHint('该值组件不能放入此参数', true);
      return;
    }
    workspace.removeFreeValue(index);
    onChange(JSON.parse(JSON.stringify(comp)) as Record<string, unknown>);
  };

  const takeRef = (dragged: { token: string; comp: Record<string, unknown> }): void => {
    if (!ValueModel.canUse(dragged.comp, kind, { depth, allowAny, allowList, allowed }, valueEditorData())) {
      setHint('该值组件不能放入此参数', true);
      endValueDrag();
      return;
    }
    consumeValueDrag(dragged.token);
    onChange(JSON.parse(JSON.stringify(dragged.comp)) as Record<string, unknown>);
  };

  const onDrop = (event: DragEvent<HTMLSpanElement>): void => {
    const fromSlot = readValueDrag(event.nativeEvent);
    if (fromSlot) {
      event.preventDefault();
      takeRef(fromSlot);
      return;
    }
    const plain = event.dataTransfer.getData('text/plain') || '';
    const legacy = event.dataTransfer.getData('application/x-trigger-free-value') || '';
    if (plain.startsWith('ve:')) {
      event.preventDefault();
      takeAt(Number(plain.slice(3)));
      return;
    }
    if (legacy) {
      event.preventDefault();
      takeAt(Number(legacy));
    }
  };

  if (value && ValueModel.isComponent(value)) {
    const mode = ValueModel.modeOf(value) || 'state';
    return (
      <span className="tws-value-slot">
        {/* 用 span 而不是 button：值组件文案里会内嵌参数输入框 */}
        <span
          className="tws-value-chip"
          data-value-mode={mode}
          role="button"
          tabIndex={0}
          title={
            mode === 'param'
              ? '参数占位；名称/类型/映射在第三区维护，可拖到其它兼容参数槽'
              : '点击编辑值组件；可拖到其它参数槽或游离值区'
          }
          draggable
          onDragStart={(event) => {
            const origin = event.target as Element;
            // 从参数框的输入控件里拖：不拖动整颗 chip
            if (origin.closest('input, select, textarea')) {
              event.preventDefault();
              return;
            }
            // 内嵌的值组件会自己发起拖拽，别覆盖它的负载
            const nested = origin.closest('.tws-value-chip, .tws-free-chip');
            if (nested && nested !== event.currentTarget) return;
            beginValueDrag(event.nativeEvent, value, () => onChange(undefined));
          }}
          onDragEnd={() => endValueDrag()}
          onClick={(event) => {
            if ((event.target as Element).closest('[data-arg-box]')) return;
            configure(value);
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            configure(value);
          }}
        >
          <ValueCompText
            comp={value}
            onArgChange={(arg, next) =>
              onChange({ ...value, args: { ...((value.args as Record<string, unknown>) || {}), [arg]: next } })
            }
          />
        </span>
        <button
          type="button"
          className="tws-value-remove"
          title="移除值组件"
          onClick={() => onChange(undefined)}
        >
          ×
        </button>
      </span>
    );
  }

  return (
    <span
      className="tws-value-slot"
      onDragOver={(event) => {
        if (
          event.dataTransfer.types.includes('text/plain') ||
          event.dataTransfer.types.includes('application/x-trigger-free-value') ||
          event.dataTransfer.types.includes(VALUE_REF_MIME)
        ) {
          event.preventDefault();
        }
      }}
      onDrop={onDrop}
    >
      {literal}
    </span>
  );
}
