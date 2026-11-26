// 展示文本：文本 + 插入参数/插槽的所见即所得编辑；多段模板（when/then）用二选一切换。
import { useRef, useState } from 'react';
import type { DisplaySegment } from '@dl/shared';
import { Icon } from '../../../../components/Icon';
import { SegmentTextEditor, type SegmentTextEditorHandle } from '../SegmentTextEditor';
import type { SymbolSelect } from '../SentenceCard';
import type { HoleInfo, SlotInfo } from '../model/holes';

export interface DisplayBlock {
  key: string;
  label: string;
  segments: DisplaySegment[];
  onChange: (next: DisplaySegment[]) => void;
  /** 有值表示这一段在当前形态下不可用 */
  disabledReason?: string;
}

export function DisplayTemplates({
  blocks,
  activeKey,
  onActiveChange,
  holes,
  slots,
  onSelectSymbol,
  countSegments,
}: {
  blocks: DisplayBlock[];
  activeKey: string;
  onActiveChange: (key: string) => void;
  holes: HoleInfo[];
  slots: SlotInfo[];
  onSelectSymbol?: (symbol: SymbolSelect) => void;
  /** 统计“展示引用”时使用的段落集合；缺省只用当前段（单模板形态） */
  countSegments?: readonly DisplaySegment[];
}) {
  const editorRef = useRef<SegmentTextEditorHandle | null>(null);
  const [, force] = useState(0);
  const active = blocks.find((block) => block.key === activeKey) ?? blocks[0];
  const disabledActive = Boolean(active?.disabledReason);

  const insert = (value: string): void => {
    if (!editorRef.current) return;
    if (value.startsWith('hole:')) editorRef.current.insert({ kind: 'param', key: value.slice(5) });
    if (value.startsWith('slot:')) editorRef.current.insert({ kind: 'slot', name: value.slice(5) });
  };

  const formalHoles = holes.filter((hole) => hole.formal);

  return (
    <section className="u-display-sec" data-component="DisplayTemplates">
      <div className="u-rsec-head">
        <span className="cn">展示文本</span>
        <span className="line" />
        <span className="u-sub">调用方看到的句子</span>
      </div>

      <div className="u-tpl-tools">
        {blocks.length > 1 && (
          <div className="u-seg2" role="group" aria-label="展示段落">
            {blocks.map((block) => (
              <button
                key={block.key}
                type="button"
                className={block.key === active?.key ? 'on' : ''}
                disabled={Boolean(block.disabledReason)}
                title={block.disabledReason ?? block.label}
                onClick={() => onActiveChange(block.key)}
              >
                {block.disabledReason && <Icon name="lock" size={11} />}
                {block.label}
              </button>
            ))}
          </div>
        )}
        <select
          className="tge-input tge-select u-insert"
          value=""
          title={disabledActive ? active?.disabledReason : '在光标处插入参数或插槽'}
          disabled={disabledActive}
          onMouseDown={() => force((n) => n + 1)}
          onChange={(event) => {
            const value = event.target.value;
            if (!value) return;
            insert(value);
            event.target.value = '';
          }}
        >
          <option value="">插入…</option>
          {formalHoles.length > 0 && (
            <optgroup label="参数">
              {formalHoles.map((hole) => (
                <option key={hole.name} value={`hole:${hole.name}`}>
                  {hole.name}
                </option>
              ))}
            </optgroup>
          )}
          {slots.length > 0 && (
            <optgroup label="插槽">
              {slots.map((info) => (
                <option key={info.slot.name} value={`slot:${info.slot.name}`}>
                  {info.annotation}
                </option>
              ))}
            </optgroup>
          )}
        </select>
      </div>

      {active && !disabledActive && (
        <>
          <SegmentTextEditor
            segments={active.segments}
            holes={holes}
            slots={slots}
            onChange={active.onChange}
            onSelectSymbol={onSelectSymbol}
            onReady={(handle) => {
              editorRef.current = handle;
            }}
            placeholder="输入调用方看到的句子，例如「当 {据点} 的守军低于 3 时，提示……」。参数和插槽用「插入…」放到光标处。"
            ariaLabel={`${active.label}展示文本`}
          />
          <div className="u-display-foot">
            {formalHoles.length === 0 && <span>还没有正式参数；先在宏体里绑定参数洞。</span>}
            {formalHoles.map((hole) => {
              const count = countParam(countSegments ?? active.segments, hole.name);
              return (
                <span key={hole.name} className={`u-rule ${count === 1 ? 'ok' : 'bad'}`}>
                  <Icon name={count === 1 ? 'check' : 'warn'} size={10} />
                  {hole.name} ×{count}
                </span>
              );
            })}
            <span className="spacer" />
            <span>展示只影响显示，不影响执行</span>
          </div>
        </>
      )}

      {active && disabledActive && (
        <div className="u-tpl-locked" aria-disabled="true">
          <Icon name="lock" size={12} />
          <span>{active.disabledReason}</span>
        </div>
      )}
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
