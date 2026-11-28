// "…"菜单落位：贴按钮下方、下方放不下翻到上方、越界平移。
import { describe, expect, it } from 'vitest';
import { placeSlotMenu } from '../../src/editor/trigger/editor/ui/slot/SlotMenu';

const viewport = { width: 1500, height: 900 };
const size = { width: 272, height: 101 };
// 按钮 18×22，点在 (808, 590)
const anchor = { left: 808, top: 590, bottom: 612 };

describe('placeSlotMenu', () => {
  it('下方放得下时贴着按钮下方 4px', () => {
    expect(placeSlotMenu(anchor, size, viewport)).toEqual({ left: 808, top: 616 });
  });

  it('下方放不下时翻到上方，且同样只留 4px（不是按固定 300px 估算）', () => {
    // 视口只有 700 高：612 + 101 + 8 越界 → 上翻到 590 - 101 - 4
    expect(placeSlotMenu(anchor, size, { width: 1500, height: 700 })).toEqual({ left: 808, top: 485 });
    // 翻上去后菜单底边与按钮顶边只差 4px
    expect(590 - 485 - 101).toBe(4);
  });

  it('右侧越界时向左平移，仍留 8px 边距', () => {
    expect(placeSlotMenu({ ...anchor, left: 1400 }, size, viewport)).toEqual({ left: 1220, top: 616 });
  });

  it('左侧越界时回到 8px 边距', () => {
    expect(placeSlotMenu({ ...anchor, left: 0 }, size, viewport)).toEqual({ left: 8, top: 616 });
  });

  it('上下都放不下时至少露出菜单顶部', () => {
    const tall = { width: 272, height: 800 };
    expect(placeSlotMenu(anchor, tall, { width: 1500, height: 700 })).toEqual({ left: 808, top: 8 });
  });
});
