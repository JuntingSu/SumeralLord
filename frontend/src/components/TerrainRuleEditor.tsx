// 地形触发器规则编辑器：多条规则、条件树、效果列表与相对地块选择。
// 视觉沿用地图编辑器触发器编辑器：E 容器 + “当/则”两臂 + 紧凑组件卡。
import { useEffect, useMemo, useState } from 'react';
import {
  allowedTerrainTileKeys,
  collectTerrainVarIds,
  validateTerrainRules,
  type TerrainAxialOffset,
  type TerrainDelayUnit,
  type TerrainRule,
  type TerrainRuleCondition,
} from '@dl/shared';
import { ConditionEditor, defaultCondition } from './terrain-rules/ConditionEditor';
import { EffectEditor, defaultEffect } from './terrain-rules/EffectEditor';
import './terrain-rules/terrain-rules.css';

const CONDITION_LABELS: Record<TerrainRuleCondition['op'], string> = {
  and: '全部满足',
  or: '任一满足',
  not: '不满足',
  soldier_enter: '兵进入',
  soldier_leave: '兵离开',
  turn_start: '回合开始',
  phase_start: '阶段开始',
  phase_end: '阶段结束',
  var_assert: '变量断言',
  soldier_assert: '兵断言',
};

const DELAY_UNITS: Array<{ value: TerrainDelayUnit; label: string }> = [
  { value: 'intent', label: '意图' },
  { value: 'turn', label: '回合' },
  { value: 'round', label: '轮次' },
];

function conditionSummary(condition: TerrainRuleCondition): string {
  if (condition.op === 'and' || condition.op === 'or') {
    return `${CONDITION_LABELS[condition.op]}(${condition.items.length})`;
  }
  if (condition.op === 'not') return `不满足(${conditionSummary(condition.item)})`;
  return CONDITION_LABELS[condition.op];
}

function nextRuleId(rules: readonly TerrainRule[]): string {
  const used = new Set(rules.map((rule) => rule.id));
  let index = 1;
  while (used.has(`r${index}`)) index += 1;
  return `r${index}`;
}

function defaultRule(id: string): TerrainRule {
  return {
    id,
    priority: 0,
    once: false,
    repeatable: false,
    when: defaultCondition('soldier_enter'),
    effects: [defaultEffect('remove_soldier')],
  };
}

interface Props {
  rules: TerrainRule[];
  reachIn: TerrainAxialOffset[];
  reachOut: TerrainAxialOffset[];
  /** 只读：可切换查看触发器，但不能修改任何字段 */
  readOnly?: boolean;
  onChange: (rules: TerrainRule[]) => void;
}

export function TerrainRuleEditor({
  rules,
  reachIn,
  reachOut,
  readOnly = false,
  onChange,
}: Props) {
  const [selectedId, setSelectedId] = useState<string | null>(rules[0]?.id ?? null);

  useEffect(() => {
    if (!rules.some((rule) => rule.id === selectedId)) {
      setSelectedId(rules[0]?.id ?? null);
    }
  }, [rules, selectedId]);

  const varIds = useMemo(() => collectTerrainVarIds(rules), [rules]);
  const validationError = useMemo(() => {
    const allowedTiles = allowedTerrainTileKeys(reachIn, reachOut);
    return validateTerrainRules(rules, { allowedTiles });
  }, [rules, reachIn, reachOut]);

  const selected = rules.find((rule) => rule.id === selectedId) ?? null;

  const updateRule = (id: string, patch: Partial<TerrainRule>) => {
    onChange(rules.map((rule) => (rule.id === id ? { ...rule, ...patch } : rule)));
  };

  const removeRule = (id: string) => {
    onChange(rules.filter((rule) => rule.id !== id));
    if (selectedId === id) setSelectedId(null);
  };

  const addRule = () => {
    const rule = defaultRule(nextRuleId(rules));
    onChange([...rules, rule]);
    setSelectedId(rule.id);
  };

  return (
    <div className={`terrain-rule-editor${readOnly ? ' trg-readonly' : ''}`}>
      <datalist id="terrain-rule-var-ids">
        {varIds.map((id) => (
          <option key={id} value={id} />
        ))}
      </datalist>

      <div className="trg-layout">
        <aside className="trg-side">
          <div className="trg-side-head">
            <span>触发器（{rules.length}）</span>
            {readOnly ? null : (
              <button type="button" onClick={addRule} title="新建触发器">
                ＋ 新建
              </button>
            )}
          </div>
          <div className="trg-list">
            {rules.length === 0 ? (
              <p className="trg-hint">
                还没有触发器规则。新建后会自动绑定本格/出入邻居作为可选目标。
              </p>
            ) : (
              rules.map((rule) => (
                <div
                  key={rule.id}
                  className={`trg-item${rule.id === selectedId ? ' editing' : ''}`}
                  onClick={() => setSelectedId(rule.id)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') setSelectedId(rule.id);
                  }}
                >
                  <div className="trg-item-info">
                    <span className="trg-item-id">{rule.id}</span>
                    <span className="trg-item-badge">P{rule.priority ?? 0}</span>
                  </div>
                  <div className="trg-item-summary">
                    {conditionSummary(rule.when)} · {rule.effects.length} 效果
                  </div>
                  <div className="trg-item-actions">
                    {readOnly ? null : (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          removeRule(rule.id);
                        }}
                        title="删除触发器"
                      >
                        删除
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
          <p className="trg-hint">
            执行顺序：地形触发器整体先于地图触发器；地形层按地形槽位升序 → 地块坐标升序 → 优先级降序。
          </p>
        </aside>

        <section className="trg-main">
          {validationError ? <p className="trg-hint err">{validationError}</p> : null}

          {!selected ? (
            <div className="trg-empty">选择或新建一条触发器规则</div>
          ) : (
            <>
              <div className="trg-editing">
                {selected.id} · 优先级{' '}
                <input
                  type="number"
                  className="trg-param"
                  style={{ width: 60 }}
                  value={selected.priority ?? 0}
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    updateRule(selected.id, { priority: Number.isInteger(n) ? n : 0 });
                  }}
                />
              </div>
              <div className="trg-scroll">
                <div className="trg-e">
                  <div className="trg-arm" data-arm="cond">
                    <div className="trg-arm-head">
                      <span className="trg-arm-label">当</span>
                    </div>
                    <div className="trg-row">
                      <ConditionEditor
                        value={selected.when}
                        reachIn={reachIn}
                        reachOut={reachOut}
                        varIds={varIds}
                        onChange={(when) => updateRule(selected.id, { when })}
                      />
                    </div>
                  </div>

                  <div className="trg-arm" data-arm="effect">
                    <div className="trg-arm-head">
                      <span className="trg-arm-label">则</span>
                      <select
                        className="trg-param trg-once-select"
                        value={selected.once ? 'once' : 'repeat'}
                        onChange={(e) =>
                          updateRule(selected.id, { once: e.target.value === 'once' })
                        }
                        title="一次性 / 可重复使用"
                      >
                        <option value="repeat">可重复使用</option>
                        <option value="once">一次性</option>
                      </select>
                      <label className="trg-label" title="同一事务内允许重复触发">
                        <input
                          type="checkbox"
                          checked={selected.repeatable === true}
                          onChange={(e) =>
                            updateRule(selected.id, { repeatable: e.target.checked })
                          }
                        />{' '}
                        同事务可重复
                      </label>
                      <label className="trg-delay" title="整条触发器的效果在延迟到期后一起执行">
                        <input
                          type="checkbox"
                          checked={selected.delay !== undefined}
                          onChange={(e) =>
                            updateRule(selected.id, {
                              delay: e.target.checked ? { amount: 1, unit: 'turn' } : undefined,
                            })
                          }
                        />
                        <span>延迟</span>
                        <select
                          className="trg-param"
                          value={selected.delay?.unit ?? 'turn'}
                          disabled={!selected.delay}
                          onChange={(e) => {
                            if (!selected.delay) return;
                            updateRule(selected.id, {
                              delay: {
                                amount: selected.delay.amount,
                                unit: e.target.value as TerrainDelayUnit,
                              },
                            });
                          }}
                        >
                          {DELAY_UNITS.map((item) => (
                            <option key={item.value} value={item.value}>
                              {item.label}
                            </option>
                          ))}
                        </select>
                        <input
                          type="number"
                          min={1}
                          className="trg-param"
                          value={selected.delay?.amount ?? 1}
                          disabled={!selected.delay}
                          onChange={(e) => {
                            if (!selected.delay) return;
                            const n = Number(e.target.value);
                            updateRule(selected.id, {
                              delay: {
                                amount: Number.isInteger(n) && n > 0 ? n : 1,
                                unit: selected.delay.unit,
                              },
                            });
                          }}
                        />
                      </label>
                      <span className="trg-actions">
                        {readOnly ? null : (
                          <button
                            type="button"
                            onClick={() =>
                              updateRule(selected.id, {
                                effects: [...selected.effects, defaultEffect('remove_soldier')],
                              })
                            }
                          >
                            ＋ 效果
                          </button>
                        )}
                      </span>
                    </div>
                    <div className="trg-row">
                      {selected.effects.map((effect, index) => (
                        <EffectEditor
                          key={index}
                          value={effect}
                          reachIn={reachIn}
                          reachOut={reachOut}
                          onChange={(next) =>
                            updateRule(selected.id, {
                              effects: selected.effects.map((item, i) =>
                                i === index ? next : item,
                              ),
                            })
                          }
                          onRemove={() =>
                            updateRule(selected.id, {
                              effects: selected.effects.filter((_, i) => i !== index),
                            })
                          }
                          onMoveUp={
                            index > 0
                              ? () =>
                                  updateRule(selected.id, {
                                    effects: (() => {
                                      const next = [...selected.effects];
                                      [next[index - 1], next[index]] = [
                                        next[index],
                                        next[index - 1],
                                      ];
                                      return next;
                                    })(),
                                  })
                              : undefined
                          }
                          onMoveDown={
                            index < selected.effects.length - 1
                              ? () =>
                                  updateRule(selected.id, {
                                    effects: (() => {
                                      const next = [...selected.effects];
                                      [next[index + 1], next[index]] = [
                                        next[index],
                                        next[index + 1],
                                      ];
                                      return next;
                                    })(),
                                  })
                              : undefined
                          }
                        />
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
