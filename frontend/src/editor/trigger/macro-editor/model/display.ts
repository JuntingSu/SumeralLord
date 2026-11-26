// 展示文本 ⇄ 可编辑片段：文本、参数 chip、插槽 chip 与不可编辑的组展开。
import type { DisplaySegment } from '@dl/shared';

export type EditableSegment =
  | { kind: 'text'; text: string }
  | { kind: 'param'; key: string }
  | { kind: 'slot'; name: string }
  | { kind: 'group'; segments: EditableSegment[] }
  | { kind: 'patch'; keys?: string[]; separator?: string; fallback?: string }
  | { kind: 'list'; key: string; separator?: string; emptyText?: string; max?: number };

/** 只把 group / firstUse 展开为可编辑结构；文本/参数/插槽/列表/patch 保留。 */
export function toEditable(segments: readonly DisplaySegment[]): EditableSegment[] {
  const out: EditableSegment[] = [];
  for (const segment of segments) {
    if (segment.kind === 'group' || segment.kind === 'firstUse') {
      out.push(...toEditable(segment.segments));
    } else {
      out.push({ ...segment });
    }
  }
  return out;
}

export function fromEditable(segments: readonly EditableSegment[]): DisplaySegment[] {
  return segments.map((segment) => ({ ...segment }));
}

export function displayText(segments: readonly EditableSegment[]): string {
  return segments
    .map((segment) => {
      if (segment.kind === 'text') return segment.text;
      if (segment.kind === 'param') return `{${segment.key}}`;
      if (segment.kind === 'slot') return `[${segment.name}]`;
      if (segment.kind === 'list') return `{${segment.key}}`;
      if (segment.kind === 'patch') return '…';
      return displayText(segment.segments);
    })
    .join('');
}

export function countParam(segments: readonly DisplaySegment[], key: string): number {
  let count = 0;
  for (const segment of segments) {
    if (segment.kind === 'param' && segment.key === key) count += 1;
    else if (segment.kind === 'group' || segment.kind === 'firstUse') {
      count += countParam(segment.segments, key);
    }
  }
  return count;
}

export function allParamKeys(segments: readonly DisplaySegment[]): string[] {
  const out: string[] = [];
  const visit = (list: readonly DisplaySegment[]): void => {
    for (const segment of list) {
      if (segment.kind === 'param') {
        if (!out.includes(segment.key)) out.push(segment.key);
      } else if (segment.kind === 'group' || segment.kind === 'firstUse') visit(segment.segments);
    }
  };
  visit(segments);
  return out;
}

export function allSlotNames(segments: readonly DisplaySegment[]): string[] {
  const out: string[] = [];
  const visit = (list: readonly DisplaySegment[]): void => {
    for (const segment of list) {
      if (segment.kind === 'slot') {
        if (!out.includes(segment.name)) out.push(segment.name);
      } else if (segment.kind === 'group' || segment.kind === 'firstUse') visit(segment.segments);
    }
  };
  visit(segments);
  return out;
}

/** 洞改名：同步展示文本里的参数 chip。 */
export function renameParam(segments: DisplaySegment[], from: string, to: string): DisplaySegment[] {
  return segments.map((segment) => {
    if (segment.kind === 'param') return segment.key === from ? { ...segment, key: to } : segment;
    if (segment.kind === 'group' || segment.kind === 'firstUse') {
      return { ...segment, segments: renameParam(segment.segments, from, to) };
    }
    return segment;
  });
}

export function removeParam(segments: DisplaySegment[], key: string): DisplaySegment[] {
  return segments.filter((segment) => {
    if (segment.kind === 'param' && segment.key === key) return false;
    return true;
  }).map((segment) => {
    if (segment.kind === 'group' || segment.kind === 'firstUse') {
      return { ...segment, segments: removeParam(segment.segments, key) };
    }
    return segment;
  });
}

/** 保证相邻文本合并；空文本丢弃。 */
export function normalizeSegments(segments: EditableSegment[]): EditableSegment[] {
  const out: EditableSegment[] = [];
  for (const segment of segments) {
    if (segment.kind === 'text') {
      if (!segment.text) continue;
      const last = out[out.length - 1];
      if (last && last.kind === 'text') last.text += segment.text;
      else out.push({ kind: 'text', text: segment.text });
      continue;
    }
    out.push(segment);
  }
  return out;
}

export function hasContent(segments: readonly EditableSegment[]): boolean {
  return displayText(segments).trim().length > 0;
}
