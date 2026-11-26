// 符号坞的数据契约：组件宏会话与触发器组合会话各自适配，坞本身不关心宿主形态。
import type { DisplaySegment, SlotDef, TypeId } from '@dl/shared';
import type { MacroMeta } from '../../editor/model/types';
import type { HoleInfo, SlotInfo, ValueInfo } from './holes';

export interface SymbolApi {
  /** 供参数/插槽统计“展示引用”的展示段落（多个模板时按顺序拼接） */
  displaySegments: readonly DisplaySegment[];
  holes: HoleInfo[];
  slots: SlotInfo[];
  values: ValueInfo[];
  newHole(): string;
  renameHole(from: string, to: string): void;
  removeOrphanHole(name: string): void;
  setHoleTypeDefault(name: string, type: TypeId | undefined): void;
  newSlot(kind: 'condition' | 'effect'): string;
  updateSlot(name: string, patch: Partial<SlotDef>): void;
  removeSlot(name: string): void;
}

/** 组件宏会话的 api 直接满足该契约，只需补 displaySegments 与 removeOrphanHole。 */
export function symbolApiFromMacroEditor(api: {
  meta: MacroMeta;
  setMeta: (updater: (meta: MacroMeta) => MacroMeta) => void;
  holes: HoleInfo[];
  slots: SlotInfo[];
  values: ValueInfo[];
  newHole(): string;
  renameHole(from: string, to: string): void;
  setHoleTypeDefault(name: string, type: TypeId | undefined): void;
  newSlot(kind: 'condition' | 'effect'): string;
  updateSlot(name: string, patch: Partial<SlotDef>): void;
  removeSlot(name: string): void;
}): SymbolApi {
  return {
    displaySegments: api.meta.display.template,
    holes: api.holes,
    slots: api.slots,
    values: api.values,
    newHole: api.newHole,
    renameHole: api.renameHole,
    removeOrphanHole: (name) => {
      api.setMeta((current) => ({
        ...current,
        orphanHoles: (current.orphanHoles ?? []).filter((entry) => entry !== name),
      }));
    },
    setHoleTypeDefault: api.setHoleTypeDefault,
    newSlot: api.newSlot,
    updateSlot: api.updateSlot,
    removeSlot: api.removeSlot,
  };
}
