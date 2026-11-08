// 参数值槽：字面量或“当前值”组件；当前值配置由 StateValueConfig 提供。
import { useState, type ReactNode } from 'react';
import {
  STATE_PATH_DEFS,
  parseStatePath,
  type TerrainAxialOffset,
  type TerrainParamKind,
  type TerrainStateValueRef,
} from '@dl/shared';
import { StateValueConfig } from './StateValueConfig';

function refSummary(ref: TerrainStateValueRef): string {
  const def =
    STATE_PATH_DEFS.find((item) => item.template === ref.gamestate) ??
    parseStatePath(ref.gamestate)?.def;
  const label = def ? def.label : ref.gamestate;
  const args = ref.args;
  if (!args) return label;
  const parts = Object.entries(args).map(([key, value]) => {
    if (
      key === 'tile' &&
      typeof value === 'object' &&
      value !== null &&
      'q' in value &&
      'r' in value
    ) {
      return `(${value.q},${value.r})`;
    }
    return String(value);
  });
  return `${label}${parts.length ? ` · ${parts.join(' · ')}` : ''}`;
}

interface Props {
  value?: TerrainStateValueRef;
  kind: TerrainParamKind;
  reachIn: readonly TerrainAxialOffset[];
  reachOut: readonly TerrainAxialOffset[];
  onChange: (ref: TerrainStateValueRef | undefined) => void;
  children: ReactNode;
}

export function TerrainValueSlot({
  value,
  kind,
  reachIn,
  reachOut,
  onChange,
  children,
}: Props) {
  const [open, setOpen] = useState(false);

  return (
    <span className="trg-value-slot">
      {value ? (
        <>
          <button
            type="button"
            className="trg-value-chip"
            onClick={() => setOpen(true)}
            title="点击修改当前值"
          >
            当前值 · {refSummary(value)}
          </button>
          <button
            type="button"
            className="trg-value-remove"
            onClick={() => onChange(undefined)}
            title="移除值组件"
          >
            ×
          </button>
        </>
      ) : (
        <>
          {children}
          <button
            type="button"
            className="trg-value-add"
            onClick={() => setOpen(true)}
            title="使用当前值填充"
          >
            ＋值
          </button>
        </>
      )}
      {open ? (
        <StateValueConfig
          initial={value}
          kind={kind}
          reachIn={reachIn}
          reachOut={reachOut}
          onCancel={() => setOpen(false)}
          onConfirm={(ref) => {
            onChange(ref);
            setOpen(false);
          }}
        />
      ) : null}
    </span>
  );
}
