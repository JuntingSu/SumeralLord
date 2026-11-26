// 文本 picker 弹窗：文本输入 + gamestate 变量生成并插入到光标位置。
// gamestate 的参数行复用标准参数槽（与 state_assert.args 同款），类型/域/拾取器行为保持一致。
import { useEffect, useMemo, useRef, useState } from 'react';
import type { GamestateGroup, ParamDef } from '@dl/shared';
import { parseStateTextTokens } from '@dl/shared';
import { insertTokenAt } from '../../registry/text-token';
import type { EditorNode, EditorParam } from '../model/types';
import type { PickerRequest } from '../pickers/modal-service';
import {
  buildTextFields,
  buildTextToken,
  initialTextArgs,
  textTokenLabel,
  TEXT_GROUP_LABELS,
  type TextFieldOption,
} from '../pickers/text-template';
import { useEditorUi } from './context';
import { ParamSlot } from './slot/ParamSlot';

type TextRequest = Extract<PickerRequest, { kind: 'text' }>;

export function TextPickerModal({
  request,
  suspended,
  onCancel,
  onConfirm,
}: {
  request: TextRequest;
  /** 棋盘拾取期间临时隐藏（草稿与光标仍保留）。 */
  suspended?: boolean;
  onCancel(): void;
  onConfirm(text: string): void;
}) {
  const { profile, mapView } = useEditorUi();
  const fields = useMemo(() => buildTextFields(), []);
  const groups = useMemo(() => {
    const map = new Map<GamestateGroup, TextFieldOption[]>();
    for (const entry of fields) {
      const list = map.get(entry.group) ?? [];
      list.push(entry);
      map.set(entry.group, list);
    }
    return [...map.entries()];
  }, [fields]);

  const [draft, setDraft] = useState(request.value);
  const [fieldTemplate, setFieldTemplate] = useState(fields[0]?.template ?? '');
  const field = fields.find((entry) => entry.template === fieldTemplate);
  const [args, setArgs] = useState<Record<string, EditorParam>>(() =>
    field ? initialTextArgs(field, profile.context, mapView) : {},
  );

  /** 参数槽只读 node.uid / family / op，值只存在弹窗本地，不写文档。 */
  const node = useMemo<EditorNode>(
    () => ({
      kind: 'component',
      uid: '__text_picker__',
      family: 'value',
      op: 'text_picker',
      params: {},
      slots: {},
    }),
    [],
  );

  const token = buildTextToken(field, args);
  const tokens = useMemo(() => parseStateTextTokens(draft), [draft]);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  /** 最后一次已知光标/选区；焦点离开 textarea 后仍按它插入。 */
  const selection = useRef({ start: request.value.length, end: request.value.length });
  const wasSuspended = useRef(false);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);

  /** 棋盘拾取结束：把焦点和光标还给文本框。 */
  useEffect(() => {
    if (wasSuspended.current && !suspended) {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(selection.current.start, selection.current.end);
      }
    }
    wasSuspended.current = !!suspended;
  }, [suspended]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        onConfirm(draft);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [draft, onConfirm]);

  const changeField = (next: string): void => {
    const found = fields.find((entry) => entry.template === next);
    setFieldTemplate(next);
    setArgs(found ? initialTextArgs(found, profile.context, mapView) : {});
  };

  const rememberSelection = (): void => {
    const el = textareaRef.current;
    if (!el) return;
    selection.current = { start: el.selectionStart, end: el.selectionEnd };
  };

  const insert = (): void => {
    if (!token) return;
    const el = textareaRef.current;
    // 焦点还在文本框时以实时选区为准；焦点已移走时回忆最后一次位置。
    const live =
      el && document.activeElement === el
        ? { start: el.selectionStart, end: el.selectionEnd }
        : selection.current;
    const { text, cursor } = insertTokenAt(draft, live.start, live.end, token);
    setDraft(text);
    selection.current = { start: cursor, end: cursor };
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(cursor, cursor);
    });
  };

  return (
    <div
      className={`tge-modal-backdrop${suspended ? ' tge-modal-suspended' : ''}`}
      onClick={onCancel}
    >
      <div
        className="tge-modal tge-modal-wide tge-textpicker"
        role="dialog"
        aria-modal="true"
        aria-label={request.title ?? '编辑文本'}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="tge-modal-head">
          <div className="tge-modal-titles">
            <strong>{request.title ?? '编辑文本'}</strong>
            <span className="tge-modal-sub">插入 gamestate 变量，运行时按实际局面替换</span>
          </div>
          <button type="button" className="tge-modal-x" aria-label="关闭" onClick={onCancel}>
            ✕
          </button>
        </div>

        <div className="tge-modal-body tge-textpicker-body">
          <div className="tge-textpicker-main">
            <textarea
              ref={textareaRef}
              className="tge-textpicker-input"
              value={draft}
              spellCheck={false}
              placeholder="输入文本，例如：第 {gamestate.turn} 回合"
              onChange={(event) => setDraft(event.target.value)}
              onSelect={rememberSelection}
              onClick={rememberSelection}
              onKeyUp={rememberSelection}
              onBlur={rememberSelection}
            />
            <div className="tge-textpicker-meta">
              <span>{draft.length} 字</span>
              <span>{tokens.length} 个变量</span>
            </div>
            <div className="tge-textpicker-chips">
              {tokens.length === 0 && (
                <span className="tge-textpicker-empty">还没有变量，右侧生成后插入</span>
              )}
              {tokens.map((info, index) => (
                <span
                  key={`${info.token}-${index}`}
                  className={`tge-token-chip${info.valid ? '' : ' tge-token-chip-bad'}`}
                  title={info.path}
                >
                  {textTokenLabel(info)}
                </span>
              ))}
            </div>
          </div>

          <aside className="tge-gs">
            <div className="tge-gs-head">插入 gamestate</div>
            <select
              className="tge-input tge-select tge-gs-field"
              value={fieldTemplate}
              aria-label="gamestate 字段"
              onChange={(event) => changeField(event.target.value)}
            >
              {groups.map(([group, list]) => (
                <optgroup key={group} label={TEXT_GROUP_LABELS[group]}>
                  {list.map((entry) => (
                    <option key={entry.template} value={entry.template}>
                      {entry.label}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>

            {field && field.args.length > 0 && (
              <div className="tge-gs-args">
                {field.args.map((arg) => {
                  const param: ParamDef = {
                    key: arg.name,
                    label: arg.label,
                    type: { kind: 'static', accepted: [arg.type] },
                  };
                  return (
                    <span className="tge-path-arg" key={arg.name}>
                      <span className="tge-arg-key">{arg.label}</span>
                      <ParamSlot
                        node={node}
                        param={param}
                        value={args[arg.name]}
                        path={arg.name}
                        accepted={[arg.type]}
                        profile={profile}
                        focus={false}
                        variant="inline"
                        allowComponents={false}
                        dropEnabled={false}
                        onChange={(next) => {
                          if (next.kind !== 'literal') return;
                          setArgs((prev) => ({ ...prev, [arg.name]: next }));
                        }}
                        onFocus={() => undefined}
                      />
                    </span>
                  );
                })}
              </div>
            )}

            <div className={`tge-gs-token${token ? '' : ' tge-gs-token-empty'}`} title={token ?? undefined}>
              {token ?? '补齐参数后可插入'}
            </div>
            <button type="button" className="tge-gs-insert" disabled={!token} onClick={insert}>
              插入到光标
            </button>
            <p className="tge-gs-note">
              变量在运行时按局面求值。文本是静态字符串，值组件与参数洞写不进去，因此这里只提供字面量参数。
            </p>
          </aside>
        </div>

        <div className="tge-modal-foot">
          <span className="tge-textpicker-hint">Esc 取消 · Ctrl+Enter 确定</span>
          <span className="tge-spacer" />
          <button type="button" className="tge-mini" onClick={onCancel}>
            取消
          </button>
          <button type="button" className="tge-submit" onClick={() => onConfirm(draft)}>
            确定
          </button>
        </div>
      </div>
    </div>
  );
}
