// 布尔值组件编辑器：A（引用条件 bool）与 B（内联条件表达式）的 React 弹窗。
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { TriggerDraftNode } from '../../legacy/trigger-model';
import { useWorkspace, useWorkspaceRuntime } from '../workspace-context';
import { ComponentCard } from './TriggerScriptPanel';

export function BoolValueEditorHost() {
  const editor = useWorkspace((s) => s.boolEditor);
  const inline = useWorkspace((s) => s.inline);
  const commit = useWorkspace((s) => s.commitBoolEditor);
  const close = useWorkspace((s) => s.closeBoolEditor);
  const buildInline = useWorkspace((s) => s.buildInlineCondition);
  const runtime = useWorkspaceRuntime();
  const [cid, setCid] = useState('');

  useEffect(() => {
    if (!editor) return;
    if (editor.comp.mode === 'boolRef' && typeof editor.comp.cid === 'string') {
      setCid(editor.comp.cid);
    } else {
      const candidates = runtime.build.boolConditionCandidates() as Array<{ cid?: string }>;
      setCid(candidates[0]?.cid ? String(candidates[0].cid) : '');
    }
  }, [editor, runtime]);

  if (!editor) return null;
  if (typeof document === 'undefined') return null;

  const mode = editor.comp.mode;
  const candidates = runtime.build.boolConditionCandidates() as Array<{
    cid?: string;
    op?: string;
    label?: string;
  }>;
  const root =
    editor.rootUid !== undefined
      ? inline.find((node: TriggerDraftNode) => node.uid === editor.rootUid)
      : undefined;

  const confirm = (): void => {
    if (mode === 'boolRef') {
      if (!cid) return;
      commit({ ...editor.comp, mode: 'boolRef', cid });
      return;
    }
    if (mode === 'boolCond') {
      if (!root) return;
      const dsl = buildInline(root);
      const next = { ...editor.comp, mode: 'boolCond', dsl } as Record<string, unknown>;
      delete next.rootUid;
      commit(next);
    }
  };

  return createPortal(
    <div className="tws-modal-backdrop" role="presentation" onClick={close}>
      <div
        className="tws-modal tws-bool-editor"
        role="dialog"
        aria-modal="true"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="tws-modal-head">
          <span>{mode === 'boolRef' ? '布尔引用' : '内联条件'}</span>
          <button type="button" className="tws-mini" title="关闭" onClick={close}>
            ×
          </button>
        </div>
        {mode === 'boolRef' ? (
          <div className="tws-modal-body">
            {candidates.length ? (
              <label className="tws-row">
                <span className="tws-if-label">引用条件</span>
                <select className="tws-input" value={cid} onChange={(e) => setCid(e.target.value)}>
                  {candidates.map((node) => (
                    <option key={String(node.cid)} value={String(node.cid)}>
                      {String(node.cid)} · {node.label || node.op || '条件'}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <p className="tws-hint tws-error">当前触发器还没有可引用的条件组件。</p>
            )}
          </div>
        ) : (
          <div className="tws-modal-body">
            <p className="tws-hint">内联条件只用于取值，不会作为触发器的“当”条件参与触发判定。</p>
            {root ? (
              <div className="tws-inline-cond">
                <ComponentCard node={root} rootMode />
              </div>
            ) : (
              <p className="tws-hint tws-error">内联条件不存在，请关闭后重试。</p>
            )}
          </div>
        )}
        <div className="tws-modal-foot">
          <button type="button" className="tws-btn" onClick={close}>
            取消
          </button>
          <button type="button" className="tws-primary" onClick={confirm} disabled={!cid && mode === 'boolRef'}>
            确定
          </button>
        </div>
      </div>
    </div>,
    document.querySelector('.new-map-editor') ?? document.body,
  );
}
