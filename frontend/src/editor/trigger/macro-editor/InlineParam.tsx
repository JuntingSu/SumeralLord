// 句子内联参数：与卡片/面板共用同一个参数槽；输入方式与值组件都走 "…" 入口。
import type { ParamDef, TypeId } from '@dl/shared';
import { getParamAt } from '../editor/model/nodes';
import type { EditorNode } from '../editor/model/types';
import { useEditorUi } from '../editor/ui/context';
import { ParamSlot } from '../editor/ui/slot/ParamSlot';

interface InlineParamProps {
  node: EditorNode;
  param: ParamDef;
  path: string;
  accepted: TypeId[];
}

export function InlineParam({ node, param, path, accepted }: InlineParamProps) {
  const { dispatch, profile } = useEditorUi();
  const value = getParamAt(node, path);
  return (
    <span className="socket" data-socket>
      <span className="valwrap">
        <ParamSlot
          node={node}
          param={param}
          value={value}
          path={path}
          accepted={accepted}
          profile={profile}
          focus={false}
          variant="inline"
          onChange={(next) => dispatch({ type: 'setParam', uid: node.uid, path, value: next })}
          onFocus={() =>
            dispatch({
              type: 'setFocus',
              focus: { kind: 'valueParam', nodeUid: node.uid, paramPath: path, accepted },
            })
          }
        />
      </span>
    </span>
  );
}
