// 地形宿主：左列规则列表 + 主列五区；onChange 直接写回 TerrainLogic.rules。
import { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { ComponentDef, TriggerDefV4 } from '@dl/shared';
import { getComponent, walkComponent } from '@dl/shared';
import { createDefaultNode } from '../model/defaults';
import { fromTriggerDef } from '../model/from-shared';
import { createTerrainProfile } from '../model/profile';
import { buildTriggerDef } from '../model/to-shared';
import type { EditorDoc, TriggerMeta, UidAllocator } from '../model/types';
import { createAllocator } from '../model/types';
import { createEditorState, editorReducer } from '../state/editor-reducer';
import { createTerrainPickerHost } from '../pickers/terrain-picker-host';
import { TriggerEditor } from '../ui/TriggerEditor';

function allocatorFor(def: TriggerDefV4): UidAllocator {
  const cids = new Set<string>();
  const add = (node: TriggerDefV4['when']): void => {
    walkComponent(node, '', (component) => {
      if (component.cid) cids.add(component.cid);
    });
  };
  add(def.when);
  def.effects.forEach(add);
  for (const entry of def.components ?? []) {
    cids.add(entry.cid);
    add(entry.node);
  }
  return createAllocator(cids);
}

function metaOf(rule: TriggerDefV4): TriggerMeta {
  return {
    id: rule.id,
    priority: rule.priority ?? 0,
    once: rule.once === true,
    repeatable: rule.repeatable === true,
    ...(rule.delay ? { delay: { ...rule.delay } } : {}),
  };
}

function collectTerrainVars(rules: readonly TriggerDefV4[]): string[] {
  const vars = new Set<string>();
  const visit = (node: TriggerDefV4['when']): void => {
    walkComponent(node, '', (component) => {
      if (component.op !== 'declare' && component.op !== 'change' && component.op !== 'variable_value') return;
      const id = component.params.var_id;
      if (id?.kind === 'literal' && typeof id.value === 'string') vars.add(id.value);
    });
  };
  for (const rule of rules) {
    visit(rule.when);
    rule.effects.forEach(visit);
  }
  return [...vars];
}

export function makeDefaultRule(rules: readonly TriggerDefV4[]): TriggerDefV4 {
  let index = rules.length + 1;
  while (rules.some((rule) => rule.id === `rule_${index}`)) index += 1;
  const ids = createAllocator();
  const context = 'terrain' as const;
  const conditionDef = getComponent('condition', 'soldier_enter') as ComponentDef;
  const spawnDef = getComponent('effect', 'spawn_soldier') as ComponentDef;
  const relativeDef = getComponent('value', 'relative_tile') as ComponentDef;
  const selfDef = getComponent('value', 'self_tile') as ComponentDef;
  /** 本格：relative_tile(anchor: self_tile, dqr: 0,0) */
  const selfOffset = () => {
    const relative = createDefaultNode(relativeDef, 'value', ids, { context });
    const self = createDefaultNode(selfDef, 'value', ids, { context });
    if (relative.node.kind === 'component' && self.node.kind === 'component') {
      relative.node.params.anchor = { kind: 'value', node: self.node };
      relative.node.params.dqr = { kind: 'literal', type: 'relativeTile', value: { q: 0, r: 0 } };
    }
    return {
      node: relative.node,
      values: [relative.node, self.node, ...relative.values, ...self.values],
    };
  };
  const condition = createDefaultNode(conditionDef, 'condition', ids, { context });
  const spawn = createDefaultNode(spawnDef, 'effect', ids, { context });
  const conditionTile = selfOffset();
  const spawnTile = selfOffset();
  if (condition.node.kind === 'component') {
    condition.node.params.tile = { kind: 'value', node: conditionTile.node };
  }
  if (spawn.node.kind === 'component') {
    spawn.node.params.tile = { kind: 'value', node: spawnTile.node };
    spawn.node.params.force = { kind: 'literal', type: 'seat', value: 1 };
    spawn.node.params.strength = { kind: 'literal', type: 'int', value: 1 };
  }
  const doc: EditorDoc = {
    condition: condition.node,
    effects: [spawn.node],
    free: [],
    values: [
      ...condition.values,
      ...spawn.values,
      ...conditionTile.values,
      ...spawnTile.values,
    ],
    macros: [],
    selection: { valueUid: null, valueTrail: [] },
  };
  return buildTriggerDef(doc, { id: `rule_${index}`, priority: 0, once: true, repeatable: false });
}

export function TerrainTriggerEditorHost({
  rules,
  onChange,
  readOnly = false,
  centerTexture = null,
}: {
  rules: TriggerDefV4[];
  onChange: (rules: TriggerDefV4[]) => void;
  readOnly?: boolean;
  centerTexture?: string | null;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(rules[0]?.id ?? null);
  const selected = rules.find((rule) => rule.id === selectedId) ?? rules[0];

  useEffect(() => {
    if (rules.length === 0) setSelectedId(null);
    else if (!rules.some((rule) => rule.id === selectedId)) setSelectedId(rules[0].id);
  }, [rules, selectedId]);

  const addRule = (): void => {
    if (readOnly) return;
    const rule = makeDefaultRule(rules);
    onChange([...rules, rule]);
    setSelectedId(rule.id);
  };

  const removeRule = (id: string): void => {
    if (readOnly) return;
    const next = rules.filter((rule) => rule.id !== id);
    onChange(next);
    setSelectedId(next[0]?.id ?? null);
  };

  const vars = useMemo(() => collectTerrainVars(rules), [rules]);

  return (
    <div className="tge-terrain">
      <aside className="tge-rule-list">
        <div className="tge-rule-head">
          <span>地形规则</span>
          <button type="button" className="tge-mini" disabled={readOnly} onClick={addRule}>
            ＋
          </button>
        </div>
        {rules.map((rule) => (
          <button
            key={rule.id}
            type="button"
            className={`tge-rule-item${rule.id === selected?.id ? ' tge-rule-item-on' : ''}`}
            onClick={() => setSelectedId(rule.id)}
          >
            <span>{rule.id}</span>
            <span className="tge-rule-meta">{rule.effects.length} 效果</span>
          </button>
        ))}
        {rules.length === 0 && <div className="tge-rule-empty">还没有规则</div>}
      </aside>

      <div className="tge-terrain-main">
        {selected ? (
          <>
            <div className="tge-terrain-bar">
              <span className="tge-terrain-anchor">相对本地块</span>
              <span className="tge-terrain-vars">
                变量：{vars.length > 0 ? vars.join('、') : '无'}
              </span>
              <span className="tge-spacer" />
              <button type="button" className="tge-mini" disabled={readOnly} onClick={() => removeRule(selected.id)}>
                删除规则
              </button>
            </div>
            <RuleEditor
              key={selected.id}
              rule={selected}
              rules={rules}
              onChange={onChange}
              readOnly={readOnly}
              centerTexture={centerTexture}
            />
          </>
        ) : (
          <div className="tge-root tge-root-empty">新建一条地形规则开始编辑。</div>
        )}
      </div>
    </div>
  );
}

function RuleEditor({
  rule,
  rules,
  onChange,
  readOnly,
  centerTexture,
}: {
  rule: TriggerDefV4;
  rules: TriggerDefV4[];
  onChange: (rules: TriggerDefV4[]) => void;
  readOnly: boolean;
  centerTexture?: string | null;
}) {
  const init = useRef<{ doc: EditorDoc; ids: UidAllocator; meta: TriggerMeta } | null>(null);
  if (!init.current) {
    const ids = allocatorFor(rule);
    init.current = { doc: fromTriggerDef(rule, ids), ids, meta: metaOf(rule) };
  }
  const [state, dispatch] = useReducer(editorReducer, undefined, () =>
    createEditorState(init.current!.doc, init.current!.ids),
  );
  const [meta, setMeta] = useState<TriggerMeta>(init.current.meta);
  const rulesRef = useRef(rules);
  rulesRef.current = rules;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const pickers = useMemo(() => createTerrainPickerHost({ centerTexture }), [centerTexture]);
  const profile = useMemo(() => createTerrainProfile({ pickers }), [pickers]);
  const issues = useMemo(() => profile.validate(state.doc, meta), [profile, state.doc, meta]);

  const lastSerialized = useRef<string | null>(null);
  useEffect(() => {
    try {
      const def = profile.serialize(state.doc, meta) as TriggerDefV4;
      const json = JSON.stringify(def);
      if (lastSerialized.current === json) return;
      const first = lastSerialized.current === null;
      lastSerialized.current = json;
      if (first) return;
      onChangeRef.current(rulesRef.current.map((entry) => (entry.id === rule.id ? def : entry)));
    } catch {
      // 条件为空等中间态不写回；校验区会提示。
    }
  }, [state.doc, meta, rule.id, profile]);

  const header = (
    <>
      <strong>{meta.id}</strong>
      <label>
        优先级
        <input
          className="tge-input"
          style={{ width: 52 }}
          type="number"
          value={meta.priority}
          disabled={readOnly}
          onChange={(event) => setMeta({ ...meta, priority: Number(event.target.value) })}
        />
      </label>
      <select
        className="tge-input tge-select"
        value={meta.once ? 'once' : 'repeat'}
        disabled={readOnly}
        onChange={(event) => setMeta({ ...meta, once: event.target.value === 'once' })}
      >
        <option value="once">一次性</option>
        <option value="repeat">可重复</option>
      </select>
    </>
  );

  return (
    <TriggerEditor
      state={state}
      dispatch={dispatch}
      profile={profile}
      issues={issues}
      mapView={null}
      readOnly={readOnly}
      header={header}
    />
  );
}
