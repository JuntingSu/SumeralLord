// 第一区：条件组合 / 效果组合 / 值 的片段编辑。
// 复用地图编辑器的组件卡片、拖放区和值组件槽；参数 chip 来自组合 store。
import { useEffect, useState } from 'react';
import { CATALOG, FREE_VALUE_OPTIONS } from '../legacy/catalog';
import * as ValueModel from '../legacy/trigger-value-model';
import { useWorkspace, useWorkspaceStore } from '../trigger/workspace-context';
import { DropRow } from '../trigger/components/TriggerScriptPanel';
import { ValueSlot } from '../trigger/components/ValueSlot';
import { ValueCompText } from '../trigger/components/ValueCompText';
import {
  createFreeValue,
  openFreeValueConfig,
  valueEditorData,
} from '../trigger/components/valueEditorBridge';
import {
  VALUE_REF_MIME,
  consumeValueDrag,
  readValueDrag,
} from '../trigger/components/valueDrag';

const ROOT_KINDS: Array<[string, string]> = [
  ['int', '整数'],
  ['tile', '地块'],
  ['seat', '座次'],
  ['owner', '归属'],
  ['text', '文本'],
  ['bool', '布尔'],
  ['terrain', '地形'],
  ['phase', '阶段'],
  ['difficulty', '难度'],
];

export function ComboScriptPanel() {
  const comboKind = useWorkspace((s) => s.comboKind);
  // cond/eff/free 在 store 里是原地 push/splice，引用不变；订阅 version 强制重渲染
  const version = useWorkspace((s) => s.version);
  void version;
  const cond = useWorkspace((s) => s.cond);
  const eff = useWorkspace((s) => s.eff);
  const free = useWorkspace((s) => s.free);
  const freeValues = useWorkspace((s) => s.freeValues);
  const rootValue = useWorkspace((s) => s.rootValue);
  const hint = useWorkspace((s) => s.hint);
  const hintError = useWorkspace((s) => s.hintError);
  const addNode = useWorkspace((s) => s.addNode);
  const addFreeValue = useWorkspace((s) => s.addFreeValue);
  const removeFreeValue = useWorkspace((s) => s.removeFreeValue);
  const updateFreeValue = useWorkspace((s) => s.updateFreeValue);
  const duplicateFreeValue = useWorkspace((s) => s.duplicateFreeValue);
  const setRootValue = useWorkspace((s) => s.setRootValue);
  const selectParam = useWorkspace((s) => s.selectParam);
  const setHint = useWorkspace((s) => s.setHint);
  const store = useWorkspaceStore();

  const isCondition = comboKind === 'condition';
  const isEffect = comboKind === 'effect';
  const isValue = comboKind === 'value';
  const ops = isCondition ? CATALOG.condition : isEffect ? CATALOG.effect : [];
  const [op, setOp] = useState(ops[0]?.op ?? '');
  const [valueMode, setValueMode] = useState('state');
  const [rootKind, setRootKind] = useState('int');

  useEffect(() => {
    setOp((isCondition ? CATALOG.condition : CATALOG.effect)[0]?.op ?? '');
  }, [comboKind, isCondition]);

  const valueModes = FREE_VALUE_OPTIONS.filter((o) =>
    isValue ? o.mode !== 'condition' && o.mode !== 'assert' : true,
  );

  const createRoot = (): void => {
    const comp = ValueModel.createDefault(
      'state',
      rootKind,
      { depth: 0, allowAny: true, allowList: true, allowed: null },
      valueEditorData() as never,
    ) as Record<string, unknown> | null;
    if (!comp) {
      setHint('该类型没有可用的当前值模板', true);
      return;
    }
    setRootValue(comp);
  };

  return (
    <div className="tws-script combo-script">
      {isCondition || isEffect ? (
        <div className="tws-toolbar">
          <select className="tws-input" value={op} onChange={(e) => setOp(e.target.value)}>
            {ops.map((d) => (
              <option key={d.op} value={d.op}>
                {d.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="tws-primary"
            onClick={() => addNode(isCondition ? 'condition' : 'effect', op, isCondition ? 'cond' : 'eff')}
          >
            ＋ 添加组件
          </button>
        </div>
      ) : null}

      <div className="tws-toolbar">
        <select
          className="tws-input"
          value={valueMode}
          onChange={(e) => setValueMode(e.target.value)}
          title="添加游离值组件"
        >
          {valueModes.map((o) => (
            <option key={o.mode} value={o.mode}>
              值 · {o.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="tws-primary"
          onClick={() => {
            const comp = createFreeValue(valueMode);
            if (comp) addFreeValue(comp);
          }}
        >
          ＋ 添加值
        </button>
      </div>

      <div className="tws-scroll">
        {isCondition ? (
          <div className="tws-arm">
            <div className="tws-arm-label">条件组合</div>
            <DropRow target="cond" children={cond} label="拖入条件组件" />
          </div>
        ) : null}

        {isEffect ? (
          <div className="tws-arm">
            <div className="tws-arm-label">效果组合</div>
            <DropRow target="eff" children={eff} label="拖入效果组件" />
          </div>
        ) : null}

        {isValue ? (
          <div className="tws-arm combo-root-card">
            <div className="tws-arm-head">
              <span className="tws-arm-label">组合值</span>
              <select
                className="tws-input"
                value={rootKind}
                onChange={(e) => setRootKind(e.target.value)}
                title="组合值类型"
              >
                {ROOT_KINDS.map(([v, label]) => (
                  <option key={v} value={v}>
                    {label}
                  </option>
                ))}
              </select>
              <button type="button" className="tws-primary" onClick={createRoot}>
                创建组合值
              </button>
            </div>
            <ValueSlot
              value={rootValue ?? undefined}
              kind={rootKind}
              allowAny
              allowList
              owner={{ kind: 'root' }}
              literal={<span className="tws-empty">拖入值组件，或点「创建组合值」</span>}
              onChange={(comp) => setRootValue(comp ?? null)}
            />
          </div>
        ) : null}

        {free.length ? (
          <div className="tws-free">
            <div className="tws-arm-label">游离组件</div>
            <DropRow target="free" children={free} label="拖入组件" />
          </div>
        ) : null}

        <div className="tws-free">
          <div className="tws-arm-label">游离值组件</div>
          <div
            className="tws-free-values"
            onDragOver={(e) => {
              if (e.dataTransfer.types.includes(VALUE_REF_MIME)) e.preventDefault();
            }}
            onDrop={(e) => {
              const dragged = readValueDrag(e.nativeEvent);
              if (!dragged) return;
              e.preventDefault();
              consumeValueDrag(dragged.token);
              store.getState().addFreeValue(JSON.parse(JSON.stringify(dragged.comp)));
            }}
          >
            {freeValues.length ? null : (
              <span className="tws-free-empty">把参数槽里的值组件拖到这里</span>
            )}
            {freeValues.map((raw, index) => {
              const comp = raw as Record<string, unknown>;
              const isParam = comp.mode === 'param';
              return (
                <span
                  key={index}
                  className={`tws-free-chip${isParam ? ' combo-param-chip' : ''}`}
                  draggable
                  data-free-index={index}
                  onDragStart={(e) => {
                    const origin = e.target as Element;
                    if (origin.closest('input, select, textarea')) {
                      e.preventDefault();
                      return;
                    }
                    const nested = origin.closest('.tws-value-chip, .tws-free-chip');
                    if (nested && nested !== e.currentTarget) return;
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData('application/x-trigger-free-value', String(index));
                    e.dataTransfer.setData('text/plain', `ve:${index}`);
                  }}
                  onClick={(e) => {
                    if ((e.target as Element).closest('[data-arg-box]')) return;
                    if (isParam) selectParam(String(comp.paramId));
                    else openFreeValueConfig(index);
                  }}
                  title={
                    isParam
                      ? '参数占位：点击在第三区定位；可拖到兼容参数槽'
                      : '拖到参数槽使用；点击配置'
                  }
                >
                  <ValueCompText
                    comp={comp}
                    onArgChange={
                      isParam
                        ? undefined
                        : (arg, next) =>
                            updateFreeValue(index, {
                              ...comp,
                              args: { ...((comp.args as Record<string, unknown>) || {}), [arg]: next },
                            })
                    }
                  />
                  <button
                    type="button"
                    className="tws-mini"
                    title="复制值组件"
                    onClick={(e) => {
                      e.stopPropagation();
                      duplicateFreeValue(index);
                    }}
                  >
                    ⧉
                  </button>
                  {isParam ? null : (
                    <button
                      type="button"
                      className="tws-mini"
                      title="删除值组件"
                      onClick={(e) => {
                        e.stopPropagation();
                        removeFreeValue(index);
                      }}
                    >
                      ×
                    </button>
                  )}
                </span>
              );
            })}
          </div>
        </div>
      </div>

      <p className={`tws-hint${hintError ? ' tws-error' : ''}`}>
        {hint || '先在第一区填满组件参数；把第三区创建的参数 chip 拖进参数槽即可对外暴露。'}
      </p>
    </div>
  );
}
