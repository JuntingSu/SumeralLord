// React 内联值组件槽：摘要 chip + 内联删除 + 拖入游离值；配置复用老版 openConfig。
import type { DragEvent, ReactNode } from 'react';
import * as ValueModel from '../../legacy/trigger-value-model';
import { useTriggerWorkspace } from '../workspace-store';
import {
  openLegacyValueConfig,
  valueEditorData,
  valueSummary,
  type OpenLegacyValueConfigOptions,
} from './valueEditorBridge';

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
  onChange,
}: ValueSlotProps) {
  const setHint = useTriggerWorkspace((s) => s.setHint);

  const configure = (comp: Record<string, unknown>): void => {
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
    };
    openLegacyValueConfig(opts);
  };

  const takeAt = (index: number): void => {
    const workspace = useTriggerWorkspace.getState();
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

  const onDrop = (event: DragEvent<HTMLSpanElement>): void => {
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
        <button
          type="button"
          className="tws-value-chip"
          data-value-mode={mode}
          title="点击编辑值组件"
          onClick={() => configure(value)}
        >
          {valueSummary(value)}
        </button>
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
          event.dataTransfer.types.includes('application/x-trigger-free-value')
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
