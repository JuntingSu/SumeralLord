// 组件库：条件/效果/值三族；点击或拖拽创建默认组件。
import { useMemo, useState } from 'react';
import type { ComponentDef, ComponentFamily } from '@dl/shared';
import { componentsOf, getComponent } from '@dl/shared';
import { createDefaultNode } from '../editor/model/defaults';
import { useDrag } from '../editor/ui/DragLayer';
import { useEditorUi } from '../editor/ui/context';
import { Icon } from './Icon';
import { famName } from './model/labels';
import type { MacroEditorApi } from './use-macro-editor';

function signature(def: ComponentDef): string {
  if (def.params.length === 0) return '无参数';
  return def.params
    .slice(0, 3)
    .map((param) => param.key)
    .join(' · ');
}

export function OpPalette({
  api,
  onToggle,
  onAdded,
}: {
  api: MacroEditorApi;
  onToggle: () => void;
  onAdded?: (family: ComponentFamily, uid: string) => void;
}) {
  const { state, dispatch, profile, mapView } = useEditorUi();
  const { start, end } = useDrag();
  const [tab, setTab] = useState<ComponentFamily>(api.meta.family === 'value' ? 'value' : api.meta.family);
  const [query, setQuery] = useState('');

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    // 效果/条件宏可以有条件值等结构组件，因此同时提供条件 op；值宏仍只提供值 op。
    const families: ComponentFamily[] =
      api.meta.family === 'value'
        ? ['value']
        : api.meta.family === 'effect'
          ? ['effect', 'condition', 'value']
          : ['condition', 'value'];
    return families.map((family) => {
      const list = componentsOf(family)
        .filter((def) => !(family === 'value' && def.op === 'ref_value'))
        .filter((def) => profile.isOpAllowed(family, def.op))
        .filter((def) => {
          if (!q) return true;
          return (
            def.display.label.toLowerCase().includes(q) ||
            def.op.toLowerCase().includes(q)
          );
        });
      return { family, list };
    });
  }, [profile, query]);

  const active = groups.find((group) => group.family === tab) ?? groups[0];
  const list = query ? groups.flatMap((group) => group.list) : active?.list ?? [];

  const add = (def: ComponentDef): void => {
    const created = createDefaultNode(def, def.family, state.ids, {
      mapView,
      context: profile.context,
    });
    if (def.family === 'value') {
      dispatch({ type: 'insertNode', node: created.node, target: { kind: 'values' }, values: created.values });
      dispatch({ type: 'selectValue', uid: created.node.uid });
    } else if (def.family === 'condition') {
      const focus = state.focus;
      // 条件值组件正在编辑时，优先填进它空着的条件槽，避免只能先去游离区再拖。
      const selectedValue = state.doc.values.find(
        (node) => node.uid === state.doc.selection.valueUid,
      );
      const selectedDef =
        selectedValue && selectedValue.kind === 'component'
          ? getComponent(selectedValue.family, selectedValue.op)
          : undefined;
      const conditionSlot = selectedDef?.slots?.find((slot) => slot.slotKind === 'condition');
      if (focus?.kind === 'conditionSlot') {
        dispatch({
          type: 'insertNode',
          node: created.node,
          target: { kind: 'slot', nodeUid: focus.nodeUid, slot: focus.slot, slotKind: 'condition' },
          values: created.values,
        });
        dispatch({ type: 'setFocus', focus: null });
      } else if (selectedValue && conditionSlot) {
        dispatch({
          type: 'insertNode',
          node: created.node,
          target: {
            kind: 'slot',
            nodeUid: selectedValue.uid,
            slot: conditionSlot.name,
            slotKind: 'condition',
          },
          values: created.values,
        });
      } else {
        dispatch({
          type: 'insertNode',
          node: created.node,
          target:
            api.meta.family === 'condition' && !state.doc.condition
              ? { kind: 'conditionRoot' }
              : { kind: 'free' },
          values: created.values,
        });
      }
    } else {
      const focus = state.focus;
      if (focus?.kind === 'effectSlot') {
        dispatch({
          type: 'insertNode',
          node: created.node,
          target: { kind: 'slot', nodeUid: focus.nodeUid, slot: focus.slot, slotKind: 'effect' },
          values: created.values,
        });
        dispatch({ type: 'setFocus', focus: null });
      } else {
        const append = api.meta.kind === 'fragment' || state.doc.effects.length === 0;
        dispatch({
          type: 'insertNode',
          node: created.node,
          target: append ? { kind: 'effect', index: state.doc.effects.length } : { kind: 'free' },
          values: created.values,
        });
      }
    }
    onAdded?.(def.family, created.node.uid);
  };

  return (
    <aside className="palette" aria-label="组件库" data-component="OpPalette">
      <div className="pal-rail">
        <button type="button" title="展开组件库" onClick={onToggle}>
          <Icon name="grid" size={16} />
        </button>
      </div>
      <div className="pal-full">
          <div className="pal-head">
            <span className="panel-title"><span className="cn">组件库</span></span>
            <span className="panel-count">{groups.reduce((sum, group) => sum + group.list.length, 0)}</span>
            <span className="spacer" />
            <button
              type="button"
              className="icon-btn"
              aria-label="收起组件库"
              title="收起"
              onClick={onToggle}
            >
              <Icon name="close" size={13} />
            </button>
          </div>
          <label className="pal-search">
            <Icon name="search" size={12} />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索组件 / op"
              aria-label="搜索组件"
            />
          </label>
          {groups.length > 1 && (
            <div className="pal-tabs" role="group" aria-label="组件族">
              {groups.map((group) => (
                <button
                  key={group.family}
                  type="button"
                  className={`pal-tab${group.family === tab && !query ? ' on' : ''}`}
                  aria-pressed={group.family === tab && !query}
                  onClick={() => {
                    setQuery('');
                    setTab(group.family);
                  }}
                >
                  {famName(group.family)}
                  <span className="n">{group.list.length}</span>
                </button>
              ))}
            </div>
          )}
          <div className="pal-scroll">
            <div className="pal-group">
              <div className="pal-group-head">
                <Icon name={tab} size={11} />
                <span className="cn">{query ? '搜索结果' : famName(active?.family ?? 'value')}</span>
                <span className="cnt">{list.length}</span>
              </div>
              {list.map((def) => (
                <div className="op-row-wrap" key={def.op}>
                  <div
                    className="op-row"
                    role="button"
                    tabIndex={0}
                    draggable
                    data-family={def.family}
                    title={`${def.display.label}（${def.op}）`}
                    onClick={() => add(def)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        add(def);
                      }
                    }}
                    onDragStart={(event) => {
                      const created = createDefaultNode(def, def.family, state.ids, {
                        mapView,
                        context: profile.context,
                      });
                      start(
                        {
                          kind: 'template',
                          node: created.node,
                          values: created.values,
                          label: def.display.label,
                        },
                        def.display.label,
                        event,
                      );
                    }}
                    onDragEnd={end}
                  >
                    <span className="op-ic">
                      <Icon name={def.family === 'condition' ? 'condition' : def.family === 'effect' ? 'effect' : 'value'} size={12} />
                    </span>
                    <span className="op-main">
                      <span className="op-line">
                        <span className="op-label">{def.display.label}</span>
                      </span>
                      <span className="op-sub">
                        <code className="op-id">{def.op}</code>
                        <span className="op-sum">{signature(def)}</span>
                      </span>
                    </span>
                  </div>
                  <button
                    type="button"
                    className="op-add"
                    aria-label={`添加${def.display.label}`}
                    title={`添加${def.display.label}`}
                    onClick={() => add(def)}
                  >
                    <Icon name="plus" size={11} />
                  </button>
                </div>
              ))}
              {list.length === 0 && <div className="pal-empty">没有匹配的组件。</div>}
            </div>
            {!query && active && (
              <div className="pal-foot">
                {active.family === 'value'
                  ? '值 op 需要放进参数位；点击会新建一个值组件并选中它。'
                  : active.family === 'effect'
                    ? '效果组件只能放进效果位或效果槽。'
                    : api.meta.family === 'effect'
                      ? '条件 op 放进入条件值组件的条件槽；选中条件值时点击直接填入，否则先放到游离区再拖入。'
                      : '条件组件只能放进条件根或条件槽。'}
              </div>
            )}
          </div>
      </div>
    </aside>
  );
}
