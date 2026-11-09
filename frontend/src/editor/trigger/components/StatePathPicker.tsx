// 老版状态路径/断言路径控件：对象→属性→参数（+ 值组件槽），以及普通 statePath 的分组选择。
import { useEffect } from 'react';
import type { MapFileData } from '@dl/shared';
import type { TriggerDraftNode } from '../../legacy/trigger-model';
import StatePaths, { type LegacyStatePathDef } from '../../legacy/statepaths';
import * as ValueModel from '../../legacy/trigger-value-model';
import { defaultPathArg, mapStateCtx } from '../helpers';
import {
  useRelaxedWorkspace,
  useWorkspace,
  useWorkspaceMap,
  useWorkspaceRuntime,
  useWorkspaceStore,
  type TriggerWorkspaceRuntime,
} from '../workspace-context';
import type { PickKind } from '../pick-rules';
import { ValueSlot } from './ValueSlot';
import {
  PATH_CATEGORY_LABELS,
  PATH_CATEGORY_ORDER,
  pathCategoriesOf,
  pathShortLabel,
} from './valueEditorBridge';

const PATH_ARG_LABELS: Record<string, string> = {
  seat: '座次',
  tile: '地块',
  trigger: '触发器',
  text: '文本',
  var: '数字变量',
};

const PICK_OF_ARG: Record<string, PickKind> = {
  seat: 'list.force',
  tile: 'board.tile',
  trigger: 'list.trigger',
  text: 'list.text',
  var: 'list.var',
};

function ctxOf(map: MapFileData | null, runtime: TriggerWorkspaceRuntime) {
  return mapStateCtx(map as never, runtime.model.collectTextIds, runtime.model.collectVarIds);
}

export function assertPathDef(node: TriggerDraftNode): LegacyStatePathDef | null {
  const raw = String(node.params.path || '');
  return (
    StatePaths.DEFS.find((d) => d.template === raw) ||
    StatePaths.parse(raw)?.def ||
    null
  );
}

export function assertPathKind(node: TriggerDraftNode): string | null {
  return assertPathDef(node)?.kind || null;
}

export function assertPathNullable(node: TriggerDraftNode): boolean {
  const def = assertPathDef(node);
  return !!(def?.nullable || def?.kind === 'owner');
}

/**
 * 断言路径变了，预期值不再适用：重置为字面量。
 * 返回原先挂着的值组件，由调用方转入游离值区（不直接丢弃）。
 */
export function resetAssertExpectation(node: TriggerDraftNode): Record<string, unknown> | null {
  const special = node.specialValues?.value;
  node.params.cmp = '=';
  node.params.value_mode = 'literal';
  node.params.value = '';
  delete node.params.value_ref;
  if (node.specialValues) delete node.specialValues.value;
  return special && ValueModel.isComponent(special)
    ? (special as Record<string, unknown>)
    : null;
}

interface PathArgLiteralProps {
  kind: string;
  value: unknown;
  onChange: (value: string) => void;
  autoPick?: boolean;
}

export function PathArgLiteral({ kind, value, onChange, autoPick = true }: PathArgLiteralProps) {
  const map = useWorkspaceMap();
  const runtime = useWorkspaceRuntime();
  const relaxed = useRelaxedWorkspace();
  const armPick = useWorkspace((s) => s.armPick);
  const ctx = ctxOf(map, runtime);
  const raw = value === undefined || value === null ? defaultPathArg(kind, ctx as never) : String(value);
  const pick = PICK_OF_ARG[kind];
  const arm = (): void => {
    if (relaxed || !autoPick || !pick) return;
    armPick(pick, PATH_ARG_LABELS[kind] || kind, (v) => onChange(String(v)));
  };

  const textInput = (placeholder: string, type: 'text' | 'number' = 'text') => (
    <input
      className="tws-input tws-arg"
      type={type}
      value={raw}
      placeholder={placeholder}
      data-param-type="pathArg"
      onFocus={arm}
      onClick={arm}
      onChange={(e) => onChange(e.target.value)}
    />
  );

  if (kind === 'seat') {
    if (relaxed) return textInput('座次，如 1 或 player');
    const seats = [...(map?.player_list || [])].sort((a, b) => a.seat - b.seat);
    return (
      <select className="tws-input tws-arg" value={raw} onFocus={arm} onClick={arm} onChange={(e) => onChange(e.target.value)}>
        {seats.map((p) => (
          <option key={p.seat} value={p.seat}>
            P{p.seat}
          </option>
        ))}
        <option value="player">玩家</option>
      </select>
    );
  }
  if (kind === 'tile') return textInput('地块序号', 'number');
  if (kind === 'trigger') {
    if (relaxed) return textInput('触发器 id');
    return (
      <select className="tws-input tws-arg" value={raw} onFocus={arm} onClick={arm} onChange={(e) => onChange(e.target.value)}>
        <option value="">—</option>
        {(map?.triggers || []).map((t) => (
          <option key={t.id} value={t.id}>
            {t.id}
          </option>
        ))}
      </select>
    );
  }
  if (kind === 'text' || kind === 'var') {
    if (relaxed) return textInput(kind === 'text' ? '文本 id' : '数字变量 id');
    const ids =
      kind === 'text'
        ? [...runtime.model.collectTextIds()]
        : [...runtime.model.collectVarIds()];
    return (
      <select className="tws-input tws-arg" value={raw} onFocus={arm} onClick={arm} onChange={(e) => onChange(e.target.value)}>
        <option value="">—</option>
        {ids.map((id) => (
          <option key={id} value={id}>
            {id}
          </option>
        ))}
      </select>
    );
  }
  return textInput('参数');
}

function argValue(
  raw: unknown,
  kind: string,
  ctx: ReturnType<typeof ctxOf>,
): unknown {
  if (raw && typeof raw === 'object' && (raw as Record<string, unknown>).mode === 'literal') {
    return (raw as Record<string, unknown>).value;
  }
  if (raw === undefined) return defaultPathArg(kind, ctx as never);
  return raw;
}

/** 主断言的路径控件：对象 → 参数（值槽） → 属性。 */
export function AssertPathPicker({ node }: { node: TriggerDraftNode }) {
  const map = useWorkspaceMap();
  const runtime = useWorkspaceRuntime();
  const store = useWorkspaceStore();
  const updateNode = useWorkspace((s) => s.updateNode);
  const defs = StatePaths.DEFS;
  const raw = String(node.params.path || '');
  const parsed = StatePaths.parse(raw);
  const currentDef =
    defs.find((d) => d.template === raw) || parsed?.def || defs[0];
  const categories = PATH_CATEGORY_ORDER.map((key) => ({
    key,
    all: defs.filter((d) => pathCategoriesOf(d).includes(key)),
  })).filter((c) => c.all.length);
  const currentCategory =
    pathCategoriesOf(currentDef).find((key) => categories.some((c) => c.key === key)) ||
    categories[0].key;
  const cat = categories.find((c) => c.key === currentCategory) || categories[0];
  const ctx = ctxOf(map, runtime);

  useEffect(() => {
    if (!raw) {
      updateNode(node.uid, (n) => {
        n.params.path = currentDef.template;
        const args: Record<string, unknown> = {};
        for (const p of currentDef.params) args[p] = defaultPathArg(p, ctx as never);
        n.filterArgs = args;
      });
      return;
    }
    if (!defs.some((d) => d.template === raw) && parsed && parsed.def.params.length > 0) {
      updateNode(node.uid, (n) => {
        n.params.path = parsed.def.template;
        n.filterArgs = { ...parsed.args, ...(n.filterArgs || {}) };
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [raw]);

  const setDef = (def: LegacyStatePathDef, resetArgs: boolean): void => {
    const before = assertPathKind(node);
    const parked: { comp?: Record<string, unknown> } = {};
    updateNode(node.uid, (n) => {
      n.params.path = def.template;
      const args: Record<string, unknown> = {};
      for (const p of def.params) {
        const prev = !resetArgs ? n.filterArgs?.[p] : undefined;
        args[p] = prev !== undefined ? prev : defaultPathArg(p, ctx as never);
      }
      n.filterArgs = args;
      if (assertPathKind(n) !== before) {
        parked.comp = resetAssertExpectation(n) ?? undefined;
      }
    });
    // 内嵌的值组件转到游离值区，而不是随路径切换被删掉
    if (parked.comp) {
      store.getState().addFreeValue(JSON.parse(JSON.stringify(parked.comp)));
    }
  };

  const setArg = (key: string, value: unknown): void => {
    updateNode(node.uid, (n) => {
      n.params.path = currentDef.template;
      n.filterArgs = { ...(n.filterArgs || {}), [key]: value };
    });
  };

  return (
    <span className="tws-path tws-assert-path">
      <select
        className="tws-input"
        value={cat.key}
        title="断言对象"
        data-assert-object
        onChange={(e) => {
          const next = categories.find((c) => c.key === e.target.value);
          if (next) setDef(next.all[0], true);
        }}
      >
        {categories.map((c) => (
          <option key={c.key} value={c.key}>
            {PATH_CATEGORY_LABELS[c.key] || c.key}
          </option>
        ))}
      </select>

      {currentDef.params.map((p) => {
        const flow = node.filterArgs?.[p];
        const isComp = ValueModel.isComponent(flow);
        const literalValue = argValue(flow, p, ctx);
        return (
          <span key={p} className="tws-path-arg">
            <span className="tws-path-arg-label" title={PATH_ARG_LABELS[p] || p}>
              {p}
            </span>
            <ValueSlot
              value={isComp ? (flow as Record<string, unknown>) : undefined}
              kind={p}
              allowAny
              allowList
              literal={
                <PathArgLiteral
                  kind={p}
                  value={isComp ? defaultPathArg(p, ctx as never) : literalValue}
                  onChange={(v) => setArg(p, v)}
                />
              }
              onChange={(comp) => setArg(p, comp || defaultPathArg(p, ctx as never))}
            />
          </span>
        );
      })}

      <select
        className="tws-input"
        value={currentDef.template}
        title="断言属性"
        data-assert-attr
        onChange={(e) => {
          const next = cat.all.find((d) => d.template === e.target.value);
          if (next) setDef(next, false);
        }}
      >
        {cat.all.map((d) => (
          <option key={d.template} value={d.template}>
            {pathShortLabel(d, cat.key)}
          </option>
        ))}
      </select>
    </span>
  );
}

/** 普通 statePath（init_ref / param_ref）：分组下拉 + 具体参数 + 拾取。 */
export function StatePathControl({
  param,
  value,
  set,
}: {
  param: { key: string; type: string; label: string };
  value: string;
  set: (value: string) => void;
}) {
  const map = useWorkspaceMap();
  const runtime = useWorkspaceRuntime();
  const relaxed = useRelaxedWorkspace();
  const ctx = ctxOf(map, runtime);
  const parsed = StatePaths.parse(value);
  const templateDef = StatePaths.DEFS.find((d) => d.template === value);
  const def = parsed?.def || templateDef || StatePaths.DEFS[0];
  const args: Record<string, string> = parsed?.args || {};
  const resolvedArgs: Record<string, string> = {};
  for (const p of def.params) {
    resolvedArgs[p] = args[p] !== undefined ? args[p] : defaultPathArg(p, ctx as never);
  }
  const armPick = useWorkspace((s) => s.armPick);

  useEffect(() => {
    if (value) return;
    const first = StatePaths.DEFS[0];
    const nextArgs: Record<string, string> = {};
    for (const p of first.params) nextArgs[p] = defaultPathArg(p, ctx as never);
    set(StatePaths.fill(first.template, nextArgs));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  const apply = (nextArgs: Record<string, string>): void => {
    set(StatePaths.fill(def.template, { ...resolvedArgs, ...nextArgs }));
  };

  return (
    <span className="tws-path tws-statepath">
      <select
        className="tws-input"
        value={def.template}
        title={param.label}
        onChange={(e) => {
          const next = StatePaths.DEFS.find((d) => d.template === e.target.value);
          if (!next) return;
          const nextArgs: Record<string, string> = {};
          for (const p of next.params) {
            nextArgs[p] = resolvedArgs[p] !== undefined ? resolvedArgs[p] : defaultPathArg(p, ctx as never);
          }
          set(StatePaths.fill(next.template, nextArgs));
        }}
      >
        {Object.entries(StatePaths.GROUPS).map(([group, label]) => {
          const groupDefs = StatePaths.DEFS.filter((d) => d.group === group);
          if (!groupDefs.length) return null;
          return (
            <optgroup key={group} label={label}>
              {groupDefs.map((d) => (
                <option key={d.template} value={d.template}>
                  {d.label}
                </option>
              ))}
            </optgroup>
          );
        })}
      </select>
      {def.params.map((p) => {
        const pick = PICK_OF_ARG[p];
        const current = resolvedArgs[p];
        return (
          <span key={p} className="tws-row">
            <span className="tws-path-arg-label" title={PATH_ARG_LABELS[p] || p}>
              {p}
            </span>
            <PathArgLiteral
              kind={p}
              value={current}
              autoPick={false}
              onChange={(v) => apply({ [p]: v })}
            />
            {!relaxed && pick && p !== 'text' && p !== 'var' ? (
              <button
                type="button"
                className="tws-pick"
                title={`从地图拾取 ${PATH_ARG_LABELS[p] || p}`}
                onClick={() => armPick(pick, PATH_ARG_LABELS[p] || p, (v) => apply({ [p]: String(v) }))}
              >
                拾取
              </button>
            ) : null}
          </span>
        );
      })}
    </span>
  );
}

/** 断言比较符：整数类支持大小比较，其他只支持 = / != / 改变。 */
export function AssertCmp({ node }: { node: TriggerDraftNode }) {
  const updateNode = useWorkspace((s) => s.updateNode);
  const setNodeRef = useWorkspace((s) => s.setNodeRef);
  const kind = assertPathKind(node);
  const intLike = ['int', 'terrain', 'difficulty', 'seat', 'owner'].includes(String(kind));
  const options = intLike
    ? [
        ['=', '等于'],
        ['!=', '≠'],
        ['>', '>'],
        ['<', '<'],
        ['>=', '≥'],
        ['<=', '≤'],
        ['changed', '改变'],
      ]
    : [
        ['=', '等于'],
        ['!=', '≠'],
        ['changed', '改变'],
      ];
  const current = options.some(([v]) => v === String(node.params.cmp))
    ? String(node.params.cmp)
    : '=';
  return (
    <ValueSlot
      value={node.refs?.cmp as Record<string, unknown> | undefined}
      kind="compare"
      allowed={['param']}
      literal={
        <select
          className="tws-input"
          title="比较"
          value={current}
          onChange={(e) =>
            updateNode(node.uid, (n) => {
              n.params.cmp = e.target.value;
            })
          }
        >
          {options.map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </select>
      }
      onChange={(comp) => setNodeRef(node.uid, 'cmp', comp)}
    />
  );
}
