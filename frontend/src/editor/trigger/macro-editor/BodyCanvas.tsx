// 宏体画布：条件根 / 效果列表 / 值根，以及游离组件。
import { DropZone } from '../editor/ui/DragLayer';
import { useEditorUi } from '../editor/ui/context';
import { Icon } from './Icon';
import { SentenceCard, type SymbolSelect } from './SentenceCard';
import { famName, kindLabel } from './model/labels';
import type { HoleInfo, SlotInfo } from './model/holes';
import type { MacroEditorApi } from './use-macro-editor';

export function BodyCanvas({
  api,
  holes,
  slots,
  onOpenPalette,
  onNewHole,
  onNewSlot,
  onSelectSymbol,
}: {
  api: MacroEditorApi;
  holes: HoleInfo[];
  slots: SlotInfo[];
  onOpenPalette: () => void;
  onNewHole: () => string;
  onNewSlot: () => string;
  onSelectSymbol: (symbol: SymbolSelect) => void;
}) {
  const { state } = useEditorUi();
  const { doc } = state;
  const meta = api.meta;
  const root =
    meta.family === 'condition' ? doc.condition : meta.family === 'value' ? doc.values[0] ?? null : null;
  const empty =
    meta.family === 'condition'
      ? !doc.condition
      : meta.family === 'effect'
        ? doc.effects.length === 0
        : !doc.values[0];

  return (
    <div className="canvas-wrap" data-component="BodyCanvas">
      <div className="canvas-head">
        <div className="canvas-title">
          <strong>宏体</strong>
          <span className="fam-pill" data-family={meta.family}>
            <Icon name={meta.family} size={11} />
            {famName(meta.family)}宏
          </span>
          <span className="canvas-meta">
            <span>{kindLabel(meta.kind)}</span>
            <span className="dot" />
            <span>
              {meta.family === 'effect'
                ? `${doc.effects.length} 个顶层效果`
                : meta.family === 'condition'
                  ? doc.condition
                    ? '1 个条件根'
                    : '未放置条件'
                  : doc.values[0]
                    ? '1 个值根'
                    : '未放置值'}
            </span>
          </span>
        </div>
        <span className="spacer" />
        <div className="canvas-tools">
          <button type="button" className="icon-btn" title="组件库" aria-label="组件库" onClick={onOpenPalette}>
            <Icon name="grid" size={15} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title="新建插槽"
            aria-label="新建插槽"
            onClick={() => onNewSlot()}
          >
            <Icon name="slot" size={15} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title="新建参数"
            aria-label="新建参数"
            onClick={() => {
              const name = onNewHole();
              onSelectSymbol({ kind: 'hole', id: name });
            }}
          >
            <Icon name="hole" size={15} />
          </button>
        </div>
      </div>

      <div className="canvas">
        {empty && (
          <DropZone
            target={
              meta.family === 'condition'
                ? { kind: 'conditionRoot' }
                : meta.family === 'value'
                  ? { kind: 'valueList' }
                  : { kind: 'effectGap', index: 0 }
            }
            className="empty-body"
            title="拖入组件，或从组件库添加"
          >
            <span className="empty-glyph">
              <Icon name={meta.family} size={22} />
            </span>
            <h2>还没有宏体</h2>
            <p>
              {meta.family === 'condition'
                ? '放进一个条件组件作为宏体的根；条件值可以放在条件槽里。'
                : meta.family === 'effect'
                  ? '放进一个效果组件作为宏体的根；片段宏可以按顺序放多个效果。'
                  : '放进一个值组件作为值宏的根；调用方会把它当成一个值使用。'}
            </p>
            <div className="empty-actions">
              <button type="button" className="btn" onClick={onOpenPalette}>
                <Icon name="grid" size={13} />
                打开组件库
              </button>
              <button
                type="button"
                className="btn ghost"
                onClick={() => {
                  const name = onNewHole();
                  onSelectSymbol({ kind: 'hole', id: name });
                }}
              >
                <Icon name="hole" size={13} />
                新建参数
              </button>
            </div>
          </DropZone>
        )}

        {meta.family === 'effect' && (
          <>
            {meta.kind === 'component' && doc.effects.length > 1 && (
              <div className="armed-bar" style={{ borderColor: 'var(--danger-line)', background: 'var(--danger-soft)' }}>
                <Icon name="warn" size={13} />
                <span>单根宏只写入第一个效果；还有 {doc.effects.length - 1} 个没有位置。</span>
                <span className="spacer" />
              </div>
            )}
            <div className="effect-list">
              {doc.effects.map((node, index) => (
                <div key={node.uid} className="effect-item">
                  <SentenceCard
                    node={node}
                    index={index}
                    total={doc.effects.length}
                    root
                    holes={holes}
                    slots={slots}
                    onNewHole={onNewHole}
                    onSelectSymbol={onSelectSymbol}
                  />
                </div>
              ))}
              <DropZone
                target={{ kind: 'effectGap', index: doc.effects.length }}
                className={`drop root${doc.effects.length === 0 ? ' armed-ready' : ''}`}
                title="拖入效果组件"
              >
                ＋ 添加效果
              </DropZone>
            </div>
          </>
        )}

        {meta.family === 'condition' && root && (
          <SentenceCard
            node={root}
            root
            total={1}
            holes={holes}
            slots={slots}
            onNewHole={onNewHole}
            onSelectSymbol={onSelectSymbol}
          />
        )}

        {meta.family === 'value' && root && (
          <div className="value-root">
            <div className="canvas-note">值宏的根：调用方把它当作一个值组件使用。</div>
            <SentenceCard
              node={root}
              root
              total={doc.values.length}
              holes={holes}
              slots={slots}
              onNewHole={onNewHole}
              onSelectSymbol={onSelectSymbol}
            />
          </div>
        )}

        {doc.free.length > 0 && (
          <div className="free-zone-wrap">
            <div className="canvas-note">游离组件 · 不会写入宏体</div>
            <div className="free-zone">
              {doc.free.map((node) => (
                <div key={node.uid} className="free-item">
                  <SentenceCard
                    node={node}
                    holes={holes}
                    slots={slots}
                    onNewHole={onNewHole}
                    onSelectSymbol={onSelectSymbol}
                  />
                </div>
              ))}
              <DropZone target={{ kind: 'free' }} className="drop" title="拖入组件，先放在游离区">
                ＋
              </DropZone>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
