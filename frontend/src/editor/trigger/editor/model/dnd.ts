// 拖拽协议：payload、drop zone 字符串、合法性判定。
import type { ComponentFamily, MacroDef, TypeId } from '@dl/shared';
import { canFill } from '../../registry/cascade';
import { findNode, findValueMaster, isMacroNode, nodeDef } from './nodes';
import type { EditorDoc, EditorNode } from './types';

export interface ParamSource {
  ownerUid: string;
  path: string;
}

export type DragPayload =
  | {
      kind: 'node';
      uid: string;
      family: ComponentFamily;
      source: 'free' | 'condition' | 'effects' | 'slot';
    }
  | { kind: 'value'; uid: string; fromParam?: ParamSource }
  /** 宏参数洞（游离洞拖到参数位）。 */
  | { kind: 'hole'; name: string }
  /** 宏插槽引用：可拖到槽位、参数位，条件槽还能占位整段条件、效果槽能占位一条效果。 */
  | { kind: 'slotRef'; name: string; slotKind: 'condition' | 'effect' }
  /** 组件库模板：拖拽开始时已创建好默认节点。 */
  | { kind: 'template'; node: EditorNode; values?: EditorNode[]; label?: string };

export type DropTarget =
  | { kind: 'conditionRoot' }
  | { kind: 'conditionSlot'; nodeUid: string; slot: string }
  | { kind: 'effectGap'; index: number }
  | { kind: 'effectSlot'; nodeUid: string; slot: string }
  | { kind: 'valueParam'; nodeUid: string; path: string; accepted: TypeId[] }
  | { kind: 'free' }
  | { kind: 'valueList' };

export interface DropContext {
  doc: EditorDoc;
  macros: MacroDef[];
  allowMacros: boolean;
}

export function formatZone(target: DropTarget): string {
  switch (target.kind) {
    case 'conditionRoot':
      return 'condition:root';
    case 'conditionSlot':
      return `condition:slot:${target.nodeUid}:${target.slot}`;
    case 'effectGap':
      return `effect:gap:${target.index}`;
    case 'effectSlot':
      return `effect:slot:${target.nodeUid}:${target.slot}`;
    case 'valueParam':
      return `value-param:${target.nodeUid}:${target.path}`;
    case 'free':
      return 'free';
    case 'valueList':
      return 'value-list';
  }
}

export function parseZone(zone: string): DropTarget | null {
  if (zone === 'condition:root') return { kind: 'conditionRoot' };
  if (zone === 'free') return { kind: 'free' };
  if (zone === 'value-list') return { kind: 'valueList' };
  const conditionSlot = /^condition:slot:([^:]+):(.+)$/.exec(zone);
  if (conditionSlot) return { kind: 'conditionSlot', nodeUid: conditionSlot[1], slot: conditionSlot[2] };
  const effectSlot = /^effect:slot:([^:]+):(.+)$/.exec(zone);
  if (effectSlot) return { kind: 'effectSlot', nodeUid: effectSlot[1], slot: effectSlot[2] };
  const gap = /^effect:gap:(\d+)$/.exec(zone);
  if (gap) return { kind: 'effectGap', index: Number(gap[1]) };
  const param = /^value-param:([^:]+):(.+)$/.exec(zone);
  if (param) return { kind: 'valueParam', nodeUid: param[1], path: param[2], accepted: [] };
  return null;
}

function payloadIsMacro(payload: DragPayload, ctx: DropContext): boolean {
  if (payload.kind !== 'node') return false;
  const node = findNode(ctx.doc, payload.uid);
  return node ? isMacroNode(node) : false;
}

function valueNodeFits(payload: DragPayload, accepted: TypeId[], ctx: DropContext): boolean {
  if (payload.kind !== 'value') return false;
  const master = findValueMaster(ctx.doc, payload.uid);
  if (!master) return false;
  if (isMacroNode(master)) return ctx.allowMacros;
  const def = nodeDef(master);
  if (!def || def.family !== 'value') return false;
  if (accepted.length === 0) return false;
  return canFill(def, accepted);
}

/** 非法目标返回 false：UI 不 preventDefault、不高亮、不写状态。 */
export function canDrop(payload: DragPayload, target: DropTarget, ctx: DropContext): boolean {
  if (payload.kind === 'hole') return target.kind === 'valueParam';
  if (payload.kind === 'slotRef') {
    if (payload.slotKind === 'condition') {
      return (
        target.kind === 'conditionRoot' ||
        target.kind === 'conditionSlot' ||
        target.kind === 'valueParam'
      );
    }
    return target.kind === 'effectGap' || target.kind === 'effectSlot';
  }
  if (payload.kind === 'template') {
    const node = payload.node;
    if (isMacroNode(node)) return ctx.allowMacros && target.kind === 'free';
    switch (target.kind) {
      case 'conditionRoot':
      case 'conditionSlot':
        return node.family === 'condition';
      case 'effectGap':
      case 'effectSlot':
        return node.family === 'effect';
      case 'valueParam': {
        const def = nodeDef(node);
        return !!def && def.family === 'value' && target.accepted.length > 0 && canFill(def, target.accepted);
      }
      case 'valueList':
        return node.family === 'value';
      case 'free':
        return true;
    }
  }

  if (payloadIsMacro(payload, ctx) && !ctx.allowMacros) return false;

  if (payload.kind === 'value') {
    switch (target.kind) {
      case 'valueParam':
        return valueNodeFits(payload, target.accepted, ctx);
      case 'free':
      case 'valueList':
        return true;
      default:
        return false;
    }
  }

  switch (target.kind) {
    case 'conditionRoot':
    case 'conditionSlot':
      return payload.family === 'condition';
    case 'effectGap':
    case 'effectSlot':
      return payload.family === 'effect';
    case 'valueParam': {
      if (payload.family !== 'value') return false;
      const node = findNode(ctx.doc, payload.uid);
      const def = node ? nodeDef(node) : undefined;
      if (!def) return false;
      return target.accepted.length > 0 && canFill(def, target.accepted);
    }
    case 'free':
      return true;
    case 'valueList':
      return false;
  }
}
