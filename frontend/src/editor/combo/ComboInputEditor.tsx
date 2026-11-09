// 第二区：对外输入界面。文本 + 参数 token；token 只读，真实控件在实例化时生成。
import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import type { ComboInputSegment, ComboParam } from '@dl/shared';
import { useWorkspace, useWorkspaceStore } from '../trigger/workspace-context';
import type { ExposableSlot } from './combo-store';
import { PARAM_TYPE_LABELS } from './combo-labels';

const COMPARE_OPTIONS = [
  ['=', '='],
  ['!=', '!='],
  ['>', '>'],
  ['<', '<'],
  ['>=', '>='],
  ['<=', '<='],
  ['changed', '变化'],
] as const;
const PHASE_OPTIONS = [
  ['PREPARE', '准备阶段'],
  ['ACTION', '行动阶段'],
  ['ADD_POINT', '加点阶段'],
  ['END', '结束阶段'],
] as const;
const TERRAIN_OPTIONS = [
  ['0', '平原'],
  ['1', '据点'],
  ['3', '海洋'],
  ['4', '山地'],
  ['5', '虚空'],
] as const;
const DIFFICULTY_OPTIONS = [
  ['1', '简单'],
  ['2', '普通'],
  ['3', '困难'],
  ['255', '休闲'],
] as const;

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
};

function escapeHtml(text: string): string {
  return text.replace(/[&<>"]/g, (c) => HTML_ESCAPES[c] ?? c);
}

function widgetLabel(param: ComboParam | undefined): string {
  if (!param) return '参数';
  if (param.mapping?.length) return `${param.name} ▾`;
  if (
    param.type === 'bool' ||
    param.type === 'phase' ||
    param.type === 'terrain' ||
    param.type === 'difficulty' ||
    param.type === 'compare'
  ) {
    return `${param.name} ▾`;
  }
  if (param.type === 'int') return `${param.name} #`;
  return `${param.name} ✎`;
}

function segmentsHtml(
  segments: ComboInputSegment[],
  paramMap: Map<string, ComboParam>,
): string {
  return segments
    .map((segment) => {
      if (segment.type === 'text') {
        return escapeHtml(segment.text).replace(/\n/g, '<br>');
      }
      const param = paramMap.get(segment.paramId);
      const id = escapeHtml(segment.paramId);
      return (
        `<span class="combo-input-token" contenteditable="false" data-param-id="${id}">` +
        `<span class="combo-input-token-label">${escapeHtml(widgetLabel(param))}</span>` +
        `<span class="combo-input-token-x" contenteditable="false" data-token-remove="${id}" title="移除参数">×</span>` +
        `</span>`
      );
    })
    .join('');
}

function normalizeSegments(segments: ComboInputSegment[]): ComboInputSegment[] {
  const out: ComboInputSegment[] = [];
  for (const segment of segments) {
    if (segment.type === 'text') {
      if (!segment.text) continue;
      const last = out[out.length - 1];
      if (last && last.type === 'text') last.text += segment.text;
      else out.push({ type: 'text', text: segment.text });
    } else {
      out.push(segment);
    }
  }
  return out;
}

function serializeDom(root: HTMLElement): ComboInputSegment[] {
  const out: ComboInputSegment[] = [];
  const pushText = (text: string): void => {
    if (!text) return;
    const last = out[out.length - 1];
    if (last && last.type === 'text') last.text += text;
    else out.push({ type: 'text', text });
  };
  const walk = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      pushText(node.textContent ?? '');
      return;
    }
    if (!(node instanceof HTMLElement)) return;
    const paramId = node.dataset.paramId;
    if (paramId) {
      out.push({ type: 'param', paramId });
      return;
    }
    if (node.tagName === 'BR') {
      pushText('\n');
      return;
    }
    const block = node.tagName === 'DIV' || node.tagName === 'P';
    if (block && out.length) {
      const last = out[out.length - 1];
      if (last.type === 'text' && !last.text.endsWith('\n')) pushText('\n');
    }
    node.childNodes.forEach(walk);
  };
  root.childNodes.forEach(walk);
  return normalizeSegments(out);
}

function uniqueParamName(label: string, params: ComboParam[]): string {
  const base = (label.replace(/^参数\s*/, '').trim() || '参数').slice(0, 32);
  let name = base;
  let n = 2;
  while (params.some((p) => p.name === name)) {
    const suffix = String(n);
    n += 1;
    name = `${base.slice(0, 32 - suffix.length)}${suffix}`;
  }
  return name;
}

function PreviewControl({ param }: { param: ComboParam | undefined }) {
  if (!param) return <span className="combo-preview-unknown">?</span>;
  if (param.type === 'bool') {
    return (
      <select className="combo-preview-control" disabled>
        {(param.mapping?.length
          ? param.mapping.map((m) => [String(m.value), m.label] as [string, string])
          : ([['true', '是'], ['false', '否']] as Array<[string, string]>)
        ).map(([v, label]) => (
          <option key={v} value={v}>
            {label}
          </option>
        ))}
      </select>
    );
  }
  if (param.type === 'int') {
    if (param.mapping?.length) {
      return (
        <select className="combo-preview-control" disabled>
          {param.mapping.map((m) => (
            <option key={m.label} value={String(m.value)}>
              {m.label}
            </option>
          ))}
        </select>
      );
    }
    return <input className="combo-preview-control" type="number" disabled placeholder={param.name} />;
  }
  if (
    param.type === 'phase' ||
    param.type === 'terrain' ||
    param.type === 'difficulty' ||
    param.type === 'compare'
  ) {
    const options =
      param.type === 'phase'
        ? PHASE_OPTIONS
        : param.type === 'terrain'
          ? TERRAIN_OPTIONS
          : param.type === 'compare'
            ? COMPARE_OPTIONS
            : DIFFICULTY_OPTIONS;
    return (
      <select className="combo-preview-control" disabled>
        {options.map(([v, label]) => (
          <option key={v} value={v}>
            {label}
          </option>
        ))}
      </select>
    );
  }
  return <input className="combo-preview-control" disabled placeholder={param.name} />;
}

export function ComboInputEditor() {
  const input = useWorkspace((s) => s.input) as ComboInputSegment[];
  const params = useWorkspace((s) => s.params) as ComboParam[];
  const version = useWorkspace((s) => s.version);
  const inputRevision = useWorkspace((s) => s.inputRevision);
  const setInput = useWorkspace((s) => s.setInput);
  const setHint = useWorkspace((s) => s.setHint);
  const store = useWorkspaceStore();
  const ref = useRef<HTMLDivElement>(null);
  const lastRev = useRef(-1);
  const savedRange = useRef<Range | null>(null);
  const [preview, setPreview] = useState(false);
  const [showCandidates, setShowCandidates] = useState(true);

  const paramMap = useMemo(
    () => new Map(params.map((p) => [p.id, p])),
    [params],
  );
  const counts = useMemo(() => store.getState().getUsedParamCounts(), [version, store]);
  const candidates = useMemo(
    () =>
      (store.getState().collectExposableSlots() as ExposableSlot[]).filter(
        (slot) => !slot.exposedParamId,
      ),
    [version, store],
  );
  const inputIds = useMemo(
    () =>
      new Set(
        input.filter((s): s is { type: 'param'; paramId: string } => s.type === 'param').map((s) => s.paramId),
      ),
    [input],
  );

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (lastRev.current === inputRevision) return;
    lastRev.current = inputRevision;
    el.innerHTML = segmentsHtml(store.getState().input, paramMap);
  }, [inputRevision, paramMap, store]);

  // 参数改名/改映射时只更新 token 文案，不重建 DOM（避免光标丢失）
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.querySelectorAll<HTMLElement>('[data-param-id]').forEach((token) => {
      const label = token.querySelector<HTMLElement>('.combo-input-token-label');
      if (label) label.textContent = widgetLabel(paramMap.get(token.dataset.paramId ?? ''));
    });
  }, [paramMap]);

  const saveRange = (): void => {
    const el = ref.current;
    const sel = window.getSelection();
    if (!el || !sel || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    if (el.contains(range.startContainer)) savedRange.current = range.cloneRange();
  };

  const handleInput = (): void => {
    const el = ref.current;
    if (!el) return;
    setInput(serializeDom(el));
    saveRange();
  };

  const handleEditorClick = (event: MouseEvent<HTMLDivElement>): void => {
    const target = event.target as HTMLElement;
    const remove = target.closest('[data-token-remove]');
    if (!remove) return;
    event.preventDefault();
    event.stopPropagation();
    remove.closest('.combo-input-token')?.remove();
    const el = ref.current;
    if (!el) return;
    setInput(serializeDom(el));
    savedRange.current = null;
  };

  const insertParam = (paramId: string): void => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    let range = savedRange.current;
    if (!range || !el.contains(range.startContainer)) {
      range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
    }
    range.deleteContents();
    const token = document.createElement('span');
    token.className = 'combo-input-token';
    token.contentEditable = 'false';
    token.dataset.paramId = paramId;
    const label = document.createElement('span');
    label.className = 'combo-input-token-label';
    label.textContent = widgetLabel(paramMap.get(paramId));
    const remove = document.createElement('span');
    remove.className = 'combo-input-token-x';
    remove.contentEditable = 'false';
    remove.dataset.tokenRemove = paramId;
    remove.title = '移除参数';
    remove.textContent = '×';
    token.appendChild(label);
    token.appendChild(remove);
    const space = document.createTextNode(' ');
    range.insertNode(space);
    range.insertNode(token);
    const after = document.createRange();
    after.setStartAfter(space);
    after.collapse(true);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(after);
    savedRange.current = after.cloneRange();
    setInput(serializeDom(el));
  };

  const exposeCandidate = (slot: ExposableSlot): void => {
    const state = store.getState();
    const name = uniqueParamName(slot.label, (state.params as ComboParam[]) ?? []);
    const result = state.exposeSlot(slot.ref, name);
    if (!result.ok || !result.param) {
      setHint(result.error ?? '暴露参数失败', true);
      return;
    }
    insertParam(result.param.id);
  };

  const usedButNotInput = params.filter(
    (p) => (counts.get(p.id) ?? 0) > 0 && !inputIds.has(p.id),
  );
  const inputButNotUsed = [...inputIds].filter((id) => !(counts.get(id) ?? 0));

  return (
    <div className="combo-input">
      <div className="combo-input-palette">
        {params.length === 0 && candidates.length === 0 ? (
          <span className="combo-muted">第一区还没有可用参数。</span>
        ) : null}
        {params.map((param) => {
          const used = counts.get(param.id) ?? 0;
          const inserted = inputIds.has(param.id);
          return (
            <button
              key={param.id}
              type="button"
              className={`combo-palette-chip${used ? '' : ' disabled'}${inserted ? ' inserted' : ''}`}
              disabled={!used}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => insertParam(param.id)}
              title={used ? '插入到当前光标位置' : '该参数还没有在第一区使用'}
            >
              <span>{param.name}</span>
              <span className="combo-palette-type">{param.type}</span>
              {used ? (
                inserted ? (
                  <span className="combo-palette-ok">已插入</span>
                ) : (
                  <span className="combo-palette-warn">未插入</span>
                )
              ) : (
                <span className="combo-muted">未使用</span>
              )}
            </button>
          );
        })}
      </div>

      <div className="combo-input-candidates">
        <button
          type="button"
          className="combo-candidate-toggle"
          onClick={() => setShowCandidates((v) => !v)}
        >
          组件参数候选（{candidates.length}）{showCandidates ? ' ▴' : ' ▾'}
        </button>
        {showCandidates ? (
          <div className="combo-candidate-list">
            {candidates.length === 0 ? (
              <span className="combo-muted">第一区没有未暴露的组件参数。</span>
            ) : (
              candidates.map((slot) => (
                <button
                  key={slot.slotKey}
                  type="button"
                  className="combo-candidate-chip"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => exposeCandidate(slot)}
                  title="暴露为参数并插入第二区"
                >
                  <span>
                    {slot.cid} · {slot.label}
                  </span>
                  <span className="combo-palette-type">{PARAM_TYPE_LABELS[slot.type]}</span>
                  <span className="combo-muted">当前：{slot.current}</span>
                </button>
              ))
            )}
          </div>
        ) : null}
      </div>

      <div className="combo-input-toolbar">
        <label className="combo-check">
          <input type="checkbox" checked={preview} onChange={(e) => setPreview(e.target.checked)} />
          预览控件外观
        </label>
        <span className="combo-muted">点击参数 chip 插入；点 chip 上的 × 删除。</span>
      </div>

      <div
        ref={ref}
        className="combo-input-editor"
        contentEditable
        suppressContentEditableWarning
        data-placeholder="输入对外说明文字，并从上方插入参数……"
        onInput={handleInput}
        onFocus={saveRange}
        onKeyUp={saveRange}
        onMouseUp={saveRange}
        onBlur={saveRange}
        onMouseDown={(e) => {
          if ((e.target as HTMLElement).closest('[data-token-remove]')) e.preventDefault();
        }}
        onClick={handleEditorClick}
        onKeyDown={(e) => {
          if (e.key !== 'Enter') return;
          e.preventDefault();
          document.execCommand('insertLineBreak');
          window.requestAnimationFrame(handleInput);
        }}
        onPaste={(e) => {
          e.preventDefault();
          const text = e.clipboardData.getData('text/plain');
          document.execCommand('insertText', false, text);
          window.requestAnimationFrame(handleInput);
        }}
      />

      {preview ? (
        <div className="combo-input-preview">
          {input.map((segment, index) =>
            segment.type === 'text' ? (
              <span key={index}>{segment.text}</span>
            ) : (
              <PreviewControl key={index} param={paramMap.get(segment.paramId)} />
            ),
          )}
        </div>
      ) : null}

      {usedButNotInput.length ? (
        <p className="combo-warn">
          以下参数已在第一区使用，但还没放入第二区：
          {usedButNotInput.map((p) => p.name).join('、')}
        </p>
      ) : null}
      {inputButNotUsed.length ? (
        <p className="combo-warn">
          以下参数仍出现在第二区，但已不在第一区使用：
          {inputButNotUsed
            .map((id) => params.find((p) => p.id === id)?.name ?? id)
            .join('、')}
        </p>
      ) : null}
    </div>
  );
}
