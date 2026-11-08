// 一个参数框展示相对 (q,r)；点击打开与邻居关系同构的六边形选择器。
import { useState } from 'react';
import type { TerrainAxialOffset, TerrainRelativeTile } from '@dl/shared';
import { RelativeTilePicker } from './RelativeTilePicker';

interface Props {
  value: readonly TerrainRelativeTile[];
  reachIn: readonly TerrainAxialOffset[];
  reachOut: readonly TerrainAxialOffset[];
  /** 效果多选；条件单选 */
  multiple?: boolean;
  onChange: (tiles: TerrainRelativeTile[]) => void;
}

export function RelativeTileField({
  value,
  reachIn,
  reachOut,
  multiple = true,
  onChange,
}: Props) {
  const [open, setOpen] = useState(false);
  const text = value.length
    ? value.map((t) => (t.q === 0 && t.r === 0 ? '本格(0,0)' : `(${t.q},${t.r})`)).join(' ')
    : '未选择';

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title="点击选择相对地块"
        className="trg-param trg-select"
      >
        <span style={value.length ? undefined : { color: 'var(--dim)' }}>{text}</span>
      </button>
      {open ? (
        <RelativeTilePicker
          initial={value}
          reachIn={reachIn}
          reachOut={reachOut}
          multiple={multiple}
          onCancel={() => setOpen(false)}
          onConfirm={(tiles) => {
            onChange(tiles);
            setOpen(false);
          }}
        />
      ) : null}
    </>
  );
}
