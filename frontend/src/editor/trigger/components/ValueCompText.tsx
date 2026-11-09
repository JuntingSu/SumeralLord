// 值组件的对外文案：路径里带地块/势力参数时，把标签里的“地块/势力”换成可直接编辑的参数框。
// 参数框走普通参数逻辑（输入 + 棋盘/列表拾取），也可以再被值组件填充；点它不会展开值组件弹窗。
import * as ValueModel from '../../legacy/trigger-value-model';
import StatePaths from '../../legacy/statepaths';
import { useEditorStore } from '../../store/editorStore';
import { defaultPathArg, mapStateCtx } from '../helpers';
import { triggerRuntime } from '../workspace-store';
import { valueSummary } from './valueEditorBridge';
import { PathArgLiteral } from './StatePathPicker';
import { ValueSlot } from './ValueSlot';

/** 参数在路径标签里对应的文字；标签里找不到就退化成纯文本 */
const ARG_WORDS: Record<string, string[]> = {
  tile: ['地块'],
  seat: ['势力', '座次'],
};

type Segment = { text: string } | { arg: string };

function splitLabel(label: string, params: readonly string[]): Segment[] {
  const out: Segment[] = [];
  let rest = label;
  for (const arg of params) {
    const words = ARG_WORDS[arg];
    if (!words) continue;
    const word = words.find((w) => rest.includes(w));
    if (!word) continue;
    const at = rest.indexOf(word);
    if (at > 0) out.push({ text: rest.slice(0, at) });
    out.push({ arg });
    rest = rest.slice(at + word.length);
  }
  if (rest) out.push({ text: rest });
  return out;
}

function mapCtx() {
  const model = triggerRuntime.model;
  return mapStateCtx(useEditorStore.getState().map as never, model.collectTextIds, model.collectVarIds);
}

export interface ValueCompTextProps {
  comp: Record<string, unknown>;
  /** 参数被改动时回调；不传则参数框只读 */
  onArgChange?: (arg: string, next: unknown) => void;
}

export function ValueCompText({ comp, onArgChange }: ValueCompTextProps) {
  const mode = ValueModel.modeOf(comp) || 'state';
  if (mode !== 'state' && mode !== 'before') return <>{valueSummary(comp)}</>;

  const path = String(comp.path || '');
  const def =
    StatePaths.DEFS.find((d) => d.template === path) || StatePaths.parse(path)?.def || null;
  const segments = splitLabel(def?.label || path, def?.params || []);
  const args = (comp.args || {}) as Record<string, unknown>;
  const ctx = mapCtx();
  const inline = segments.some((seg) => 'arg' in seg);

  return (
    <>
      <span className="tws-value-mode">{mode === 'before' ? '前态' : '当前'}</span>
      {inline ? (
        <>
          <span className="tws-value-mode-sep"> · </span>
          {segments.map((seg, index) =>
            'text' in seg ? (
              <span key={index}>{seg.text}</span>
            ) : (
              <span
                key={index}
                className="tws-arg-box"
                data-arg-box
                onClick={(e) => e.stopPropagation()}
                onMouseDown={(e) => e.stopPropagation()}
              >
                <ValueSlot
                  value={
                    ValueModel.isComponent(args[seg.arg])
                      ? (args[seg.arg] as Record<string, unknown>)
                      : undefined
                  }
                  kind={seg.arg}
                  allowAny
                  allowList
                  literal={
                    <PathArgLiteral
                      kind={seg.arg}
                      value={args[seg.arg]}
                      onChange={(v) => onArgChange?.(seg.arg, v)}
                    />
                  }
                  onChange={(next) =>
                    onArgChange?.(seg.arg, next ?? defaultPathArg(seg.arg, ctx as never))
                  }
                />
              </span>
            ),
          )}
        </>
      ) : (
        <span>{` · ${def?.label || path}`}</span>
      )}
    </>
  );
}
