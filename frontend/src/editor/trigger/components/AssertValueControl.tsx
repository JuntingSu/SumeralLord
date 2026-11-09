// 主断言的预期值：字面量状态值 + 老版受限值组件槽（当前值/变量）+ 内嵌拾取。
import { useEditorStore } from '../../store/editorStore';
import { defaultPathArg, mapStateCtx, specialComponentPath } from '../helpers';
import { useTriggerWorkspace, triggerRuntime } from '../workspace-store';
import { resolvePickKind } from '../pick-rules';
import { StateValueControl } from './StateValueControl';
import { ValueSlot } from './ValueSlot';
import { assertPathNullable, assertPathKind } from './StatePathPicker';

function currentCtx() {
  const map = useEditorStore.getState().map;
  const model = triggerRuntime.model;
  return mapStateCtx(map as never, model.collectTextIds, model.collectVarIds);
}

export function AssertValueControl({ node }: { node: import('../../legacy/trigger-model').TriggerDraftNode }) {
  const updateNode = useTriggerWorkspace((s) => s.updateNode);
  const armPick = useTriggerWorkspace((s) => s.armPick);
  const kind = assertPathKind(node) || 'int';
  const nullable = assertPathNullable(node);
  const special = node.specialValues?.value as Record<string, unknown> | undefined;
  const path = String(node.params.path || '');
  const pickKind = resolvePickKind({ role: 'expected', stateKind: kind, path });
  const ctx = currentCtx();

  const setLiteral = (value: unknown): void => {
    updateNode(node.uid, (n) => {
      n.params.value = value === null || value === undefined ? 'null' : String(value);
      n.params.value_mode = 'literal';
      delete n.specialValues?.value;
    });
    useTriggerWorkspace.getState().cancelPick();
  };

  const armExpected = (): void => {
    if (special || pickKind === 'none') return;
    armPick(pickKind, '预期值', (v) => {
      setLiteral(v);
      useTriggerWorkspace.getState().cancelPick();
    });
  };

  const literal = (
    <span
      className="tws-expected-literal"
      data-param-key="value"
      data-param-type="stateValue"
      onFocusCapture={armExpected}
      onClickCapture={armExpected}
    >
      <StateValueControl
        kind={kind}
        value={node.params.value}
        nullable={nullable}
        onChange={setLiteral}
      />
    </span>
  );

  return (
    <ValueSlot
      value={special}
      kind={kind}
      allowed={['state', 'variable']}
      literalArgs
      literal={literal}
      onChange={(comp) =>
        updateNode(node.uid, (n) => {
          n.specialValues = n.specialValues || {};
          if (comp) {
            n.specialValues.value = comp;
            n.params.value_mode = 'gamestate';
            const ref = specialComponentPath(comp, {
              defaultArg: (k: string) => defaultPathArg(k, ctx as never),
            });
            if (ref) n.params.value_ref = ref;
            else delete n.params.value_ref;
          } else {
            delete n.specialValues.value;
            n.params.value_mode = 'literal';
            delete n.params.value_ref;
          }
        })
      }
    />
  );
}
