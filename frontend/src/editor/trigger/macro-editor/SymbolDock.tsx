// 符号坞：参数洞/插槽/值组件的单行列表 + 检查器。
import { useEffect, useRef, useState } from 'react';
import type { DisplaySegment, ParamDef, SlotDef } from '@dl/shared';
import { componentsOf, getComponent } from '@dl/shared';
import { createDefaultNode } from '../editor/model/defaults';
import { useDrag } from '../editor/ui/DragLayer';
import { useEditorUi } from '../editor/ui/context';
import { ParamSlot } from '../editor/ui/slot/ParamSlot';
import { Icon } from '../../../components/Icon';
import { SlotBlock, type SymbolSelect } from './SentenceCard';
import { typeLabel, slotCardinalityLabel } from './model/labels';
import type { HoleInfo, SlotInfo, ValueInfo } from './model/holes';
import type { SymbolApi } from './model/symbol-api';

export function SymbolDock({
  api,
  selected,
  onSelect,
  onNewHole,
  onNewSlot,
  collapsed,
  onToggle,
  onLocateNode,
}: {
  api: SymbolApi;
  selected: SymbolSelect | null;
  onSelect: (symbol: SymbolSelect | null) => void;
  onNewHole: () => string;
  onNewSlot: () => string;
  collapsed: boolean;
  onToggle: () => void;
  onLocateNode: (uid: string) => void;
}) {
  const { state, dispatch, mapView, profile } = useEditorUi();
  const { start, end } = useDrag();
  const [valueMenu, setValueMenu] = useState<{ left: number; top: number } | null>(null);
  const valueButton = useRef<HTMLButtonElement | null>(null);
  const formalHoles = api.holes.filter((hole) => hole.formal).length;
  const formalSlots = api.slots.filter((info) => info.formal).length;
  const formalValues = api.values.filter((info) => info.formal).length;

  const createValue = (op: string): void => {
    const def = getComponent('value', op);
    if (!def) return;
    const created = createDefaultNode(def, 'value', state.ids, {
      mapView,
      context: profile.context,
    });
    dispatch({ type: 'insertNode', node: created.node, target: { kind: 'values' }, values: created.values });
    dispatch({ type: 'selectValue', uid: created.node.uid });
    onSelect({ kind: 'value', id: created.node.uid });
    setValueMenu(null);
  };

  return (
    <section className={`dock${collapsed ? ' collapsed' : ''}`} aria-label="符号与值组件" data-component="SymbolDock">
      <div className="dock-head">
        <div className="dock-title">
          <strong>符号</strong>
          <span className="panel-count">{api.holes.length + api.slots.length + api.values.length}</span>
        </div>
        <div className="dock-counts">
          <span className="dock-count">参数 {formalHoles}/{api.holes.length}</span>
          <span className="dock-count">插槽 {formalSlots}</span>
          <span className="dock-count">值 {formalValues}/{api.values.length}</span>
        </div>
        <div className="dock-actions">
          <button
            type="button"
            className="btn sm ghost"
            title="新建参数"
            onClick={() => {
              const name = onNewHole();
              onSelect({ kind: 'hole', id: name });
            }}
          >
            <Icon name="plus" size={11} />
            参数
          </button>
          <button
            type="button"
            className="btn sm ghost"
            title="新建插槽"
            onClick={() => {
              const name = onNewSlot();
              onSelect({ kind: 'slot', id: name });
            }}
          >
            <Icon name="plus" size={11} />
            插槽
          </button>
          <button
            ref={valueButton}
            type="button"
            className="btn sm ghost"
            title="新建值组件"
            onClick={() => {
              const rect = valueButton.current?.getBoundingClientRect();
              if (!rect) return;
              setValueMenu({
                left: Math.max(8, Math.min(rect.left, window.innerWidth - 250)),
                top: rect.bottom + 6,
              });
            }}
          >
            <Icon name="plus" size={11} />
            值组件
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label={collapsed ? '展开符号坞' : '收起符号坞'}
            title={collapsed ? '展开' : '收起'}
            onClick={onToggle}
          >
            <Icon name={collapsed ? 'up' : 'down'} size={14} />
          </button>
        </div>
      </div>
      <div className="dock-body">
        <div className="dock-list">
          <div className="dock-list-inner">
            <DockGroup title="参数" count={api.holes.length}>
              {api.holes.map((hole) => (
                <div
                  key={hole.name}
                  className={`sym${selected?.kind === 'hole' && selected.id === hole.name ? ' on' : ''}${hole.formal ? '' : ' free'}`}
                  draggable
                  role="button"
                  tabIndex={0}
                  title={hole.formal ? `参数 ${hole.name} · ${typeLabel(hole.type)}` : `游离参数 ${hole.name}`}
                  onClick={() => onSelect({ kind: 'hole', id: hole.name })}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') onSelect({ kind: 'hole', id: hole.name });
                  }}
                  onDragStart={(event) =>
                    start({ kind: 'hole', name: hole.name }, `参数 ${hole.name}`, event)
                  }
                  onDragEnd={end}
                >
                  <span className="sym-ic hole"><Icon name="hole" size={11} /></span>
                  <span className="sym-main">
                    <span className="sym-line">
                      <span className="sym-name">{hole.name}</span>
                      <span className={`type-badge${hole.formal ? '' : ' muted'}`}>
                        {hole.formal ? typeLabel(hole.type) : '游离'}
                      </span>
                    </span>
                  </span>
                </div>
              ))}
            </DockGroup>
            <DockGroup title="插槽" count={api.slots.length}>
              {api.slots.map((info) => (
                <div
                  key={info.slot.name}
                  className={`sym${selected?.kind === 'slot' && selected.id === info.slot.name ? ' on' : ''}${info.formal ? '' : ' free'}`}
                  draggable
                  role="button"
                  tabIndex={0}
                  title={`${info.annotation} · ${info.slot.slotKind === 'condition' ? '条件' : '效果'}槽`}
                  onClick={() => onSelect({ kind: 'slot', id: info.slot.name })}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') onSelect({ kind: 'slot', id: info.slot.name });
                  }}
                  onDragStart={(event) =>
                    start(
                      {
                        kind: 'slotRef',
                        name: info.slot.name,
                        slotKind: info.slot.slotKind,
                      },
                      `插槽 ${info.annotation}`,
                      event,
                    )
                  }
                  onDragEnd={end}
                >
                  <span className="sym-ic slot"><Icon name="slot" size={11} /></span>
                  <span className="sym-main">
                    <span className="sym-line">
                      <span className="sym-name">{info.annotation}</span>
                      <span className={`type-badge${info.formal ? '' : ' muted'}`}>
                        {info.slot.slotKind === 'condition' ? '条件' : '效果'}
                      </span>
                    </span>
                  </span>
                </div>
              ))}
            </DockGroup>
            <DockGroup title="值组件" count={api.values.length}>
              {api.values.map((info) => (
                <div
                  key={info.node.uid}
                  className={`sym${selected?.kind === 'value' && selected.id === info.node.uid ? ' on' : ''}${info.formal ? '' : ' free'}`}
                  draggable
                  role="button"
                  tabIndex={0}
                  title={`${info.label} · ${typeLabel(info.outputType)}`}
                  onClick={() => {
                    onSelect({ kind: 'value', id: info.node.uid });
                    dispatch({ type: 'selectValue', uid: info.node.uid });
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      onSelect({ kind: 'value', id: info.node.uid });
                      dispatch({ type: 'selectValue', uid: info.node.uid });
                    }
                  }}
                  onDragStart={(event) =>
                    start({ kind: 'value', uid: info.node.uid }, info.label, event)
                  }
                  onDragEnd={end}
                >
                  <span className="sym-ic value"><Icon name="value" size={11} /></span>
                  <span className="sym-main">
                    <span className="sym-line">
                      <span className="sym-name">{info.label}</span>
                      <span className="type-badge">{typeLabel(info.outputType)}</span>
                    </span>
                  </span>
                </div>
              ))}
              {api.values.length === 0 && (
                <div className="dock-empty">还没有值组件。点击「＋ 值组件」新建，或把值 op 拖进参数位。</div>
              )}
            </DockGroup>
          </div>
        </div>
        <div className="dock-inspector">
          <div className="dock-inspector-inner">
            <Inspector
              api={api}
              selected={selected}
              onSelect={onSelect}
              onLocateNode={onLocateNode}
            />
          </div>
        </div>
      </div>
      {valueMenu && (
        <ValueMenu
          left={valueMenu.left}
          top={valueMenu.top}
          onPick={createValue}
          onClose={() => setValueMenu(null)}
        />
      )}
    </section>
  );
}

function DockGroup({ title, count, children }: { title: string; count: number; children: React.ReactNode }) {
  return (
    <div className="dock-group">
      <div className="dock-group-head">
        <span className="cn">{title}</span>
        <span className="grow" />
        <span className="dock-count">{count}</span>
      </div>
      {children}
    </div>
  );
}

function ValueMenu({
  left,
  top,
  onPick,
  onClose,
}: {
  left: number;
  top: number;
  onPick: (op: string) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const { profile } = useEditorUi();
  useEffect(() => {
    const onDown = (event: MouseEvent): void => {
      if (ref.current && !ref.current.contains(event.target as Node)) onClose();
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [onClose]);
  const list = componentsOf('value').filter(
    (def) => def.op !== 'ref_value' && profile.isOpAllowed('value', def.op),
  );
  return (
    <div ref={ref} className="pop" style={{ left, top }} onMouseDown={(event) => event.stopPropagation()}>
      <div className="pop-head"><span className="cn">新建值组件</span></div>
      <div className="pop-scroll">
        {list.map((def) => (
          <button key={def.op} type="button" className="pop-item" onClick={() => onPick(def.op)}>
            <span className="pi-main">{def.display.label}</span>
            <span className="pi-meta">{def.op}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function Inspector({
  api,
  selected,
  onSelect,
  onLocateNode,
}: {
  api: SymbolApi;
  selected: SymbolSelect | null;
  onSelect: (symbol: SymbolSelect | null) => void;
  onLocateNode: (uid: string) => void;
}) {
  const hole = selected?.kind === 'hole' ? api.holes.find((entry) => entry.name === selected.id) : undefined;
  const slot = selected?.kind === 'slot' ? api.slots.find((entry) => entry.slot.name === selected.id) : undefined;
  const value = selected?.kind === 'value' ? api.values.find((entry) => entry.node.uid === selected.id) : undefined;

  if (!hole && !slot && !value) {
    return (
      <div className="insp-empty">
        <Icon name="locate" size={20} />
        <span>选择参数、插槽或值组件查看详情</span>
      </div>
    );
  }
  if (hole) return <HoleInspector api={api} hole={hole} onSelect={onSelect} onLocateNode={onLocateNode} />;
  if (slot) return <SlotInspector api={api} info={slot} onSelect={onSelect} />;
  if (value) return <ValueInspector api={api} info={value} onSelect={onSelect} onLocateNode={onLocateNode} />;
  return null;
}

function HoleInspector({
  api,
  hole,
  onSelect,
  onLocateNode,
}: {
  api: SymbolApi;
  hole: HoleInfo;
  onSelect: (symbol: SymbolSelect | null) => void;
  onLocateNode: (uid: string) => void;
}) {
  return (
    <div className="insp">
      <div className="insp-head">
        <span className="si hole"><Icon name="hole" size={13} /></span>
        <span className="insp-title">{hole.name}</span>
        <span className="insp-sub">{hole.formal ? `${hole.occurrences.length} 处` : '游离'}</span>
      </div>
      <div className="insp-sec">
        <div className="insp-sec-head"><span className="cn">注释</span><span className="line" /></div>
        <RenameField
          value={hole.name}
          options={api.holes.map((entry) => entry.name)}
          onCommit={(next) => api.renameHole(hole.name, next)}
        />
        <div className="insp-note">注释就是参数的身份；改名会同步宏体与展示文本。</div>
      </div>
      <div className="insp-sec">
        <div className="insp-sec-head"><span className="cn">类型</span><span className="line" /></div>
        {hole.types.length === 0 && <div className="insp-note">尚未进入宏体；类型由首次出现的位置决定。</div>}
        {hole.types.length === 1 && (
          <div className="kv-mini"><span className="pill">{typeLabel(hole.types[0])}</span></div>
        )}
        {hole.types.length > 1 && (
          <>
            <select
              className="tge-input tge-select"
              value={hole.defaulted ? hole.type ?? '' : ''}
              onChange={(event) => api.setHoleTypeDefault(hole.name, event.target.value || undefined)}
            >
              <option value="">
                未指定（实例按「{typeLabel(hole.types[0])}」兜底）
              </option>
              {hole.types.map((type) => (
                <option key={type} value={type}>{typeLabel(type)}</option>
              ))}
            </select>
            <div className="insp-note">
              多个位置给出不同类型；选一个对外默认类型，实例里会预选它。
            </div>
          </>
        )}
      </div>
      {hole.occurrences.length > 0 && (
        <div className="insp-sec">
          <div className="insp-sec-head"><span className="cn">出现位置</span><span className="line" /></div>
          <div className="deriv">
            <div className="deriv-head">类型交集 {hole.types.map(typeLabel).join(' / ') || '—'}</div>
            <div className="deriv-rows">
              {hole.occurrences.map((occurrence, index) => (
                <button
                  key={`${occurrence.nodeUid}:${occurrence.path}:${index}`}
                  type="button"
                  className="deriv-row"
                  onClick={() => onLocateNode(occurrence.nodeUid)}
                >
                  <span className="dr-name">{occurrence.path}</span>
                  <span className="dr-acc">{occurrence.accepted.map(typeLabel).join(' / ')}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
      <div className="insp-sec">
        <div className="insp-sec-head"><span className="cn">展示文本</span><span className="line" /></div>
        <div className="kv-mini">
          <span className="pill">{countDisplay(api, hole.name)} 次引用</span>
        </div>
      </div>
      <div className="insp-foot">
        {!hole.formal && (
          <button
            type="button"
            className="btn sm danger-btn"
            onClick={() => {
              api.removeOrphanHole(hole.name);
              onSelect(null);
            }}
          >
            删除游离参数
          </button>
        )}
      </div>
    </div>
  );
}

function countDisplay(api: SymbolApi, name: string): number {
  let count = 0;
  const visit = (segments: readonly DisplaySegment[]): void => {
    for (const segment of segments) {
      if (segment.kind === 'param' && segment.key === name) count += 1;
      else if (segment.kind === 'group') visit(segment.segments);
    }
  };
  visit(api.displaySegments);
  return count;
}

function SlotInspector({
  api,
  info,
  onSelect,
}: {
  api: SymbolApi;
  info: SlotInfo;
  onSelect: (symbol: SymbolSelect | null) => void;
}) {
  const slot = info.slot;
  return (
    <div className="insp">
      <div className="insp-head">
        <span className="si slot"><Icon name="slot" size={13} /></span>
        <span className="insp-title">{info.annotation}</span>
        <span className="insp-sub">{slot.name}</span>
      </div>
      <div className="insp-sec">
        <div className="insp-sec-head"><span className="cn">注释</span><span className="line" /></div>
        <input
          className="tge-input"
          value={info.annotation}
          onChange={(event) => api.updateSlot(slot.name, { label: event.target.value })}
        />
        <div className="insp-note">插槽身份由内部名 {slot.name} 决定；注释只用于展示。</div>
      </div>
      <div className="insp-sec">
        <div className="insp-sec-head"><span className="cn">接口</span><span className="line" /></div>
        <div className="field-row">
          <select
            className="tge-input tge-select"
            value={slot.slotKind}
            onChange={(event) => api.updateSlot(slot.name, { slotKind: event.target.value as SlotDef['slotKind'] })}
          >
            <option value="condition">条件槽</option>
            <option value="effect">效果槽</option>
          </select>
          <select
            className="tge-input tge-select"
            value={slot.cardinality}
            onChange={(event) => api.updateSlot(slot.name, { cardinality: event.target.value as SlotDef['cardinality'] })}
          >
            <option value="single">单个</option>
            <option value="list">列表</option>
          </select>
          <label className="tge-check">
            <input
              type="checkbox"
              checked={slot.optional === true}
              onChange={(event) => api.updateSlot(slot.name, { optional: event.target.checked })}
            />
            可空
          </label>
        </div>
      </div>
      <div className="insp-sec">
        <div className="insp-sec-head"><span className="cn">使用</span><span className="line" /></div>
        <div className="kv-mini">
          <span className="pill">宏体 {info.usages} 次</span>
          <span className="pill">展示 {info.displayRefs} 次</span>
          <span className="pill">{slotCardinalityLabel(slot)}</span>
        </div>
      </div>
      <div className="insp-foot">
        <button
          type="button"
          className="btn sm danger-btn"
          disabled={info.usages > 0}
          title={info.usages > 0 ? '先从宏体移除插槽引用' : '删除插槽'}
          onClick={() => {
            api.removeSlot(slot.name);
            onSelect(null);
          }}
        >
          删除插槽
        </button>
      </div>
    </div>
  );
}

function ValueInspector({
  api,
  info,
  onSelect,
  onLocateNode,
}: {
  api: SymbolApi;
  info: ValueInfo;
  onSelect: (symbol: SymbolSelect | null) => void;
  onLocateNode: (uid: string) => void;
}) {
  const { dispatch, profile } = useEditorUi();
  const node = info.node;
  const def = node.kind === 'macro' ? undefined : getComponent(node.family, node.op);
  // 动态组（路径参数等）由 path 控件本身就地渲染（StatePathControl），这里再列一行是重复的空壳。
  const params = (def?.params ?? []).filter((param) => !param.dynamicGroup);
  return (
    <div className="insp">
      <div className="insp-head">
        <span className="si value"><Icon name="value" size={13} /></span>
        <span className="insp-title">{info.label}</span>
        <span className="insp-sub">{typeLabel(info.outputType)}</span>
      </div>
      <div className="insp-sec">
        <div className="insp-sec-head"><span className="cn">引用</span><span className="line" /></div>
        <div className="kv-mini">
          <span className="pill">被引用 {info.references} 次</span>
          {info.isRoot && <span className="pill">值宏根</span>}
          {!info.formal && <span className="pill">游离</span>}
        </div>
        {info.references > 0 && !info.isRoot && (
          <button type="button" className="btn sm ghost" onClick={() => onLocateNode(node.uid)}>
            <Icon name="locate" size={11} />
            定位主画布
          </button>
        )}
      </div>
      {params.length > 0 && (
        <div className="insp-sec">
          <div className="insp-sec-head"><span className="cn">参数</span><span className="line" /></div>
          <div className="value-params">
            {params.map((param: ParamDef) => {
              const accepted = param.type.kind === 'static' ? param.type.accepted : [];
              return (
                <div className="value-param" key={param.key}>
                  <span className="vp-key">{param.label ?? param.key}</span>
                  <span className="vp-val">
                    <ParamSlot
                      node={node}
                      param={param}
                      value={node.params[param.key]}
                      path={param.key}
                      accepted={accepted}
                      profile={profile}
                      focus={false}
                      onChange={(next) =>
                        dispatch({ type: 'setParam', uid: node.uid, path: param.key, value: next })
                      }
                      onFocus={() => undefined}
                    />
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}
      {def?.slots && def.slots.length > 0 && (
        <div className="insp-sec">
          <div className="insp-sec-head"><span className="cn">槽位</span><span className="line" /></div>
          {def.slots.map((slot) => (
            <SlotBlock
              key={slot.name}
              parent={node}
              slot={slot}
              holes={api.holes}
              slots={api.slots}
              onNewHole={api.newHole}
              onSelectSymbol={(symbol) => onSelect(symbol)}
            />
          ))}
        </div>
      )}
      <div className="insp-foot">
        <button
          type="button"
          className="btn sm danger-btn"
          disabled={info.references > 0 || info.isRoot}
          title={info.references > 0 ? '先解除参数引用' : info.isRoot ? '值宏根不能删除' : '删除值组件'}
          onClick={() => {
            dispatch({ type: 'removeNode', uid: node.uid });
            onSelect(null);
          }}
        >
          删除值组件
        </button>
      </div>
    </div>
  );
}

function RenameField({
  value,
  options,
  onCommit,
}: {
  value: string;
  options: string[];
  onCommit(next: string): void;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const listId = useRef(`mxe-hole-rename-${Math.random().toString(36).slice(2)}`).current;
  return (
    <>
      <input
        className="tge-input"
        value={draft}
        list={listId}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          if (draft.trim() && draft !== value) onCommit(draft.trim());
          else setDraft(value);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') (event.target as HTMLInputElement).blur();
          if (event.key === 'Escape') {
            setDraft(value);
            (event.target as HTMLInputElement).blur();
          }
        }}
      />
      <datalist id={listId}>
        {options.filter((option) => option !== value).map((option) => (
          <option key={option} value={option} />
        ))}
      </datalist>
    </>
  );
}
