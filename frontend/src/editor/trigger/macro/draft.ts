// 宏设计器草稿：MacroDef ⇄ 可编辑树；支持 literal/modifier/hole/slotRef。
import type {
  DisplaySegment,
  LiteralValue,
  MacroBodyNode,
  MacroDef,
  MacroKind,
  MacroParamValue,
  MacroSlotValue,
  ParamModifier,
  SlotDef,
  TypeId,
} from '@dl/shared';

export type MacroDraftParam =
  | { kind: 'literal'; type?: TypeId; value: LiteralValue }
  | { kind: 'modifier'; modifier: ParamModifier }
  | { kind: 'hole'; name: string }
  | { kind: 'slotRef'; name: string }
  | { kind: 'value'; node: MacroDraftNode };

export type MacroDraftSlot =
  | { kind: 'none' }
  | { kind: 'slotRef'; name: string }
  | { kind: 'nodes'; nodes: MacroDraftNode[] };

export interface MacroDraftNode {
  uid: number;
  op: string;
  cid?: string;
  params: Record<string, MacroDraftParam>;
  slots: Record<string, MacroDraftSlot>;
}

export interface MacroDraft {
  id: string;
  kind: MacroKind;
  family: MacroDef['family'];
  displayLabel: string;
  slots: SlotDef[];
  holeDefaults: Record<string, TypeId>;
  body: MacroDraftNode[];
}

let uidSeq = 1;
function nextUid(): number {
  return uidSeq++;
}

function fromParam(value: MacroParamValue): MacroDraftParam {
  switch (value.kind) {
    case 'literal':
      return value.type
        ? { kind: 'literal', type: value.type, value: value.value }
        : { kind: 'literal', value: value.value };
    case 'modifier':
      return { kind: 'modifier', modifier: value.modifier };
    case 'hole':
      return { kind: 'hole', name: value.name };
    case 'slotRef':
      return { kind: 'slotRef', name: value.name };
    case 'value':
      return { kind: 'value', node: fromNode(value.node) };
  }
}

function fromNode(node: MacroBodyNode): MacroDraftNode {
  const params: Record<string, MacroDraftParam> = {};
  for (const [key, value] of Object.entries(node.params)) params[key] = fromParam(value);
  const slots: Record<string, MacroDraftSlot> = {};
  for (const [key, value] of Object.entries(node.slots ?? {})) {
    slots[key] = fromSlot(value);
  }
  return { uid: nextUid(), op: node.op, params, slots, ...(node.cid ? { cid: node.cid } : {}) };
}

function isSlotRefValue(value: MacroSlotValue): value is { kind: 'slotRef'; name: string } {
  return !Array.isArray(value) && typeof value === 'object' && 'kind' in value && value.kind === 'slotRef';
}

function fromSlot(value: MacroSlotValue): MacroDraftSlot {
  if (Array.isArray(value)) return { kind: 'nodes', nodes: value.map(fromNode) };
  if (isSlotRefValue(value)) return { kind: 'slotRef', name: value.name };
  return { kind: 'nodes', nodes: [fromNode(value)] };
}

export function fromMacro(macro: MacroDef): MacroDraft {
  const bodies = Array.isArray(macro.body) ? macro.body : [macro.body];
  return {
    id: macro.id,
    kind: macro.kind,
    family: macro.family,
    displayLabel: macro.display.label,
    slots: macro.slots.map((slot) => ({ ...slot })),
    holeDefaults: { ...(macro.holeDefaults ?? {}) },
    body: bodies.map(fromNode),
  };
}

function toParam(value: MacroDraftParam): MacroParamValue {
  switch (value.kind) {
    case 'literal':
      return value.type
        ? { kind: 'literal', type: value.type, value: value.value }
        : { kind: 'literal', value: value.value };
    case 'modifier':
      return { kind: 'modifier', modifier: value.modifier };
    case 'hole':
      return { kind: 'hole', name: value.name };
    case 'slotRef':
      return { kind: 'slotRef', name: value.name };
    case 'value':
      return { kind: 'value', node: toNode(value.node) };
  }
}

function toSlot(value: MacroDraftSlot): MacroSlotValue | undefined {
  if (value.kind === 'none') return undefined;
  if (value.kind === 'slotRef') return { kind: 'slotRef', name: value.name };
  return value.nodes.map(toNode);
}

function toNode(node: MacroDraftNode): MacroBodyNode {
  const params: Record<string, MacroParamValue> = {};
  for (const [key, value] of Object.entries(node.params)) {
    params[key] = toParam(value);
  }
  const slots: Record<string, MacroSlotValue> = {};
  for (const [key, value] of Object.entries(node.slots)) {
    const slot = toSlot(value);
    if (slot !== undefined) slots[key] = slot;
  }
  return { op: node.op, params, ...(node.cid ? { cid: node.cid } : {}), ...(Object.keys(slots).length ? { slots } : {}) };
}

/** 展示模板自动生成：label + hole 参数 + slot。 */
export function buildDisplay(draft: MacroDraft): { label: string; template: DisplaySegment[] } {
  const holes = new Set<string>();
  const walk = (node: MacroDraftNode): void => {
    for (const value of Object.values(node.params)) {
      if (value.kind === 'hole') holes.add(value.name);
      else if (value.kind === 'value') walk(value.node);
    }
    for (const slot of Object.values(node.slots)) {
      if (slot.kind === 'nodes') slot.nodes.forEach(walk);
    }
  };
  draft.body.forEach(walk);
  const template: DisplaySegment[] = [{ kind: 'text', text: draft.displayLabel }];
  for (const name of holes) {
    template.push({ kind: 'text', text: '：' });
    template.push({ kind: 'param', key: name });
  }
  for (const slot of draft.slots) {
    template.push({ kind: 'text', text: ' ' });
    template.push({ kind: 'slot', name: slot.name });
  }
  return { label: draft.displayLabel, template };
}

export function toMacro(draft: MacroDraft): MacroDef {
  const body = draft.body.map(toNode);
  const display = buildDisplay(draft);
  return {
    id: draft.id.trim() || 'macro',
    schemaVersion: 1,
    version: 1,
    kind: draft.kind,
    family: draft.family,
    slots: draft.slots.map((slot) => ({ ...slot })),
    ...(Object.keys(draft.holeDefaults).length ? { holeDefaults: { ...draft.holeDefaults } } : {}),
    body: draft.kind === 'component' ? (body[0] ?? { op: 'show_text', params: {} }) : body,
    display,
  };
}
