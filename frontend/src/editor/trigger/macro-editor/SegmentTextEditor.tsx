// contenteditable 展示文本引擎：文本随意输入，参数/插槽是原子 chip。
// 组件宏的展示文本与触发器组合的 when/then 模板共用这一份渲染逻辑。
import { useEffect, useRef } from 'react';
import type { DisplaySegment } from '@dl/shared';
import {
  fromEditable,
  normalizeSegments,
  toEditable,
  type EditableSegment,
} from './model/display';
import type { SymbolSelect } from './SentenceCard';
import type { HoleInfo, SlotInfo } from './model/holes';

const MIME = 'application/x-trigger-editor';

function esc(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function textHtml(text: string): string {
  return esc(text).replace(/\n/g, '<br>');
}

function chipHtml(segment: EditableSegment, holes: HoleInfo[], slots: SlotInfo[]): string {
  if (segment.kind === 'param') {
    const hole = holes.find((entry) => entry.name === segment.key);
    const cls = hole ? 'chip chip-hole' : 'chip chip-invalid';
    return `<span class="${cls}" data-chip="param" data-key="${esc(segment.key)}" contenteditable="false" title="参数 ${esc(segment.key)}">${esc(segment.key)}</span>`;
  }
  if (segment.kind === 'slot') {
    const info = slots.find((entry) => entry.slot.name === segment.name);
    const label = info?.annotation ?? segment.name;
    const cond = info?.slot.slotKind === 'condition' ? ' cond' : '';
    return `<span class="chip chip-slot${cond}" data-chip="slot" data-name="${esc(segment.name)}" contenteditable="false" title="插槽 ${esc(label)}">${esc(label)}</span>`;
  }
  if (segment.kind === 'patch') {
    return `<span class="chip chip-value" data-chip="raw" data-seg="${esc(JSON.stringify(segment))}" contenteditable="false" title="可选参数">…</span>`;
  }
  if (segment.kind === 'list') {
    return `<span class="chip chip-value" data-chip="raw" data-seg="${esc(JSON.stringify(segment))}" contenteditable="false" title="列表参数">${esc(segment.key)}</span>`;
  }
  return '';
}

function segmentsHtml(
  segments: readonly EditableSegment[],
  holes: HoleInfo[],
  slots: SlotInfo[],
): string {
  return segments
    .map((segment) => (segment.kind === 'text' ? textHtml(segment.text) : chipHtml(segment, holes, slots)))
    .join('');
}

function readSegments(root: HTMLElement): EditableSegment[] {
  const out: EditableSegment[] = [];
  const pushText = (text: string): void => {
    if (!text) return;
    const last = out[out.length - 1];
    if (last && last.kind === 'text') last.text += text;
    else out.push({ kind: 'text', text });
  };

  const walk = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      pushText((node.textContent ?? '').replace(/\u00a0/g, ' '));
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const element = node as HTMLElement;
    const chip = element.dataset.chip;
    if (chip === 'param' && element.dataset.key) {
      out.push({ kind: 'param', key: element.dataset.key });
      return;
    }
    if (chip === 'slot' && element.dataset.name) {
      out.push({ kind: 'slot', name: element.dataset.name });
      return;
    }
    if (chip === 'raw' && element.dataset.seg) {
      try {
        out.push(JSON.parse(element.dataset.seg) as EditableSegment);
      } catch {
        pushText(element.textContent ?? '');
      }
      return;
    }
    if (element.tagName === 'BR') {
      pushText('\n');
      return;
    }
    const block = element.tagName === 'DIV' || element.tagName === 'P';
    if (block && out.length > 0) {
      const last = out[out.length - 1];
      if (!(last.kind === 'text' && last.text.endsWith('\n'))) pushText('\n');
    }
    element.childNodes.forEach(walk);
  };

  root.childNodes.forEach(walk);
  return normalizeSegments(out);
}

export interface SegmentTextEditorHandle {
  insert(segment: EditableSegment): void;
}

export function SegmentTextEditor({
  segments,
  holes,
  slots,
  onChange,
  onSelectSymbol,
  onReady,
  placeholder,
  ariaLabel,
  className,
}: {
  segments: readonly DisplaySegment[];
  holes: HoleInfo[];
  slots: SlotInfo[];
  onChange: (next: DisplaySegment[]) => void;
  onSelectSymbol?: (symbol: SymbolSelect) => void;
  /** 把插入能力交给外层（“插入…”下拉、拖拽坞） */
  onReady?: (handle: SegmentTextEditorHandle) => void;
  placeholder: string;
  ariaLabel: string;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const rangeRef = useRef<Range | null>(null);
  const editable = toEditable(segments);
  const html = segmentsHtml(editable, holes, slots);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    if (document.activeElement === element) return;
    if (element.innerHTML !== html) element.innerHTML = html;
  }, [html]);

  useEffect(() => {
    const onSelection = (): void => {
      const element = ref.current;
      const selection = window.getSelection();
      if (!element || !selection || selection.rangeCount === 0) return;
      const range = selection.getRangeAt(0);
      if (element.contains(range.commonAncestorContainer)) rangeRef.current = range.cloneRange();
    };
    document.addEventListener('selectionchange', onSelection);
    return () => document.removeEventListener('selectionchange', onSelection);
  }, []);

  const emit = (): void => {
    const element = ref.current;
    if (!element) return;
    onChange(fromEditable(readSegments(element)));
  };

  const insert = (segment: EditableSegment): void => {
    const element = ref.current;
    if (!element) return;
    element.focus();
    const selection = window.getSelection();
    let range = rangeRef.current;
    if (!range || !element.contains(range.commonAncestorContainer)) {
      range = document.createRange();
      range.selectNodeContents(element);
      range.collapse(false);
    }
    range.deleteContents();
    const holder = document.createElement('span');
    holder.innerHTML = chipHtml(segment, holes, slots);
    const chip = holder.firstElementChild;
    if (!chip) return;
    range.insertNode(chip);
    const space = document.createTextNode(' ');
    chip.parentNode?.insertBefore(space, chip.nextSibling);
    const after = document.createRange();
    after.setStart(space, 1);
    after.collapse(true);
    selection?.removeAllRanges();
    selection?.addRange(after);
    rangeRef.current = after.cloneRange();
    emit();
  };

  useEffect(() => {
    onReady?.({ insert });
    // insert 只依赖当前 ref 与回调，随每次渲染重建即可
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [holes, slots, onReady]);

  return (
    <div className="display-frame">
      <div
        ref={ref}
        className={`display-editor${className ? ` ${className}` : ''}`}
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        aria-label={ariaLabel}
        spellCheck={false}
        onInput={emit}
        onBlur={emit}
        onDrop={(event) => {
          const raw = event.dataTransfer.getData(MIME);
          if (!raw) return;
          event.preventDefault();
          try {
            const payload = JSON.parse(raw) as { kind?: string; name?: string };
            if (payload.kind === 'hole' && payload.name) insert({ kind: 'param', key: payload.name });
            if (payload.kind === 'slotRef' && payload.name) insert({ kind: 'slot', name: payload.name });
          } catch {
            // 非编辑器 payload：忽略
          }
        }}
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes(MIME)) event.preventDefault();
        }}
        onMouseDown={(event) => {
          if (!onSelectSymbol) return;
          const target = (event.target as HTMLElement).closest('[data-chip]') as HTMLElement | null;
          if (!target) return;
          if (target.dataset.chip === 'param' && target.dataset.key) {
            onSelectSymbol({ kind: 'hole', id: target.dataset.key });
          } else if (target.dataset.chip === 'slot' && target.dataset.name) {
            onSelectSymbol({ kind: 'slot', id: target.dataset.name });
          }
        }}
      />
      <div className="display-placeholder">{placeholder}</div>
    </div>
  );
}
