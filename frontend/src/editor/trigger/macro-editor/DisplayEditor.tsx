// 展示文本：contenteditable WYSIWYG；文本随意输入，参数/插槽是原子 chip。
import { useEffect, useRef } from 'react';
import type { DisplaySegment } from '@dl/shared';
import { Icon } from './Icon';
import {
  fromEditable,
  normalizeSegments,
  toEditable,
  type EditableSegment,
} from './model/display';
import type { SymbolSelect } from './SentenceCard';
import type { HoleInfo, SlotInfo } from './model/holes';
import type { MacroEditorApi } from './use-macro-editor';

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

function segmentsHtml(segments: readonly EditableSegment[], holes: HoleInfo[], slots: SlotInfo[]): string {
  return segments
    .map((segment) =>
      segment.kind === 'text' ? textHtml(segment.text) : chipHtml(segment, holes, slots),
    )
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

export function DisplayEditor({
  api,
  onSelectSymbol,
}: {
  api: MacroEditorApi;
  onSelectSymbol: (symbol: SymbolSelect) => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const rangeRef = useRef<Range | null>(null);
  const segments = toEditable(api.meta.display.template);
  const html = segmentsHtml(segments, api.holes, api.slots);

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
    const next = fromEditable(readSegments(element));
    api.setMeta((current) => ({
      ...current,
      display: { ...current.display, template: next },
    }));
  };

  const insertChip = (segment: EditableSegment): void => {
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
    holder.innerHTML = chipHtml(segment, api.holes, api.slots);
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

  const handleDrop = (event: React.DragEvent<HTMLDivElement>): void => {
    const raw = event.dataTransfer.getData(MIME);
    if (!raw) return;
    event.preventDefault();
    try {
      const payload = JSON.parse(raw) as { kind?: string; name?: string };
      if (payload.kind === 'hole' && payload.name) insertChip({ kind: 'param', key: payload.name });
      if (payload.kind === 'slotRef' && payload.name) insertChip({ kind: 'slot', name: payload.name });
    } catch {
      // 非编辑器 payload：忽略
    }
  };

  const formalHoles = api.holes.filter((hole) => hole.formal);
  const slotOptions = api.slots;

  return (
    <section className="display-sec" data-component="DisplayEditor">
      <div className="sec-bar">
        <span className="t">展示文本</span>
        <span className="sub">调用方看到的句子</span>
        <span className="sec-tools">
          <select
            className="tge-input tge-select"
            value=""
            title="在光标处插入参数或插槽"
            onMouseDown={() => {
              const element = ref.current;
              const selection = window.getSelection();
              if (!element || !selection || !selection.rangeCount) return;
              const range = selection.getRangeAt(0);
              if (element.contains(range.commonAncestorContainer)) rangeRef.current = range.cloneRange();
            }}
            onChange={(event) => {
              const value = event.target.value;
              if (!value) return;
              if (value.startsWith('hole:')) insertChip({ kind: 'param', key: value.slice(5) });
              if (value.startsWith('slot:')) insertChip({ kind: 'slot', name: value.slice(5) });
              event.target.value = '';
            }}
          >
            <option value="">插入…</option>
            {formalHoles.length > 0 && (
              <optgroup label="参数">
                {formalHoles.map((hole) => (
                  <option key={hole.name} value={`hole:${hole.name}`}>{hole.name}</option>
                ))}
              </optgroup>
            )}
            {slotOptions.length > 0 && (
              <optgroup label="插槽">
                {slotOptions.map((info) => (
                  <option key={info.slot.name} value={`slot:${info.slot.name}`}>{info.annotation}</option>
                ))}
              </optgroup>
            )}
          </select>
        </span>
      </div>
      <div className="display-body">
        <div className="display-frame">
          <div
            ref={ref}
            className="display-editor"
            contentEditable
            suppressContentEditableWarning
            role="textbox"
            aria-multiline="true"
            aria-label="宏展示文本"
            spellCheck={false}
            onInput={emit}
            onBlur={emit}
            onDrop={handleDrop}
            onDragOver={(event) => {
              if (event.dataTransfer.types.includes(MIME)) event.preventDefault();
            }}
            onMouseDown={(event) => {
              const target = (event.target as HTMLElement).closest('[data-chip]') as HTMLElement | null;
              if (!target) return;
              if (target.dataset.chip === 'param' && target.dataset.key) {
                onSelectSymbol({ kind: 'hole', id: target.dataset.key });
              } else if (target.dataset.chip === 'slot' && target.dataset.name) {
                onSelectSymbol({ kind: 'slot', id: target.dataset.name });
              }
            }}
          />
          <div className="display-placeholder">
            输入调用方看到的句子，例如「当 {'{据点}'} 的守军低于 3 时，提示……」。
            <br />
            参数和插槽用上方「插入…」放到光标处；删除 chip 即可移除引用。
          </div>
        </div>
        <div className="display-foot">
          {formalHoles.length === 0 && <span>还没有正式参数；先在宏体里绑定参数洞。</span>}
          {formalHoles.map((hole) => {
            const count = countParam(api.meta.display.template, hole.name);
            return (
              <span key={hole.name} className={`rule ${count === 1 ? 'ok' : 'bad'}`}>
                <Icon name={count === 1 ? 'check' : 'warn'} size={10} />
                {hole.name} ×{count}
              </span>
            );
          })}
          <span className="spacer" />
          <span>展示文本只影响显示，不影响执行</span>
        </div>
      </div>
    </section>
  );
}

function countParam(segments: readonly DisplaySegment[], key: string): number {
  let count = 0;
  for (const segment of segments) {
    if (segment.kind === 'param' && segment.key === key) count += 1;
    else if (segment.kind === 'group') count += countParam(segment.segments, key);
  }
  return count;
}
