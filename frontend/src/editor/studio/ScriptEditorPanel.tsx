// 剧本模式右栏：触发器五区编辑器宿主（组合实例走独立表单宿主）。
import { ComboInstanceEditorHost } from '../trigger/editor/hosts/ComboInstanceEditorHost';
import { MapTriggerEditorHost } from '../trigger/editor/hosts/MapTriggerEditorHost';
import { useMapTriggerSession } from '../trigger/editor/state/map-session';
import { Icon } from '../trigger/macro-editor/Icon';

export function ScriptEditorPanel() {
  const editing = useMapTriggerSession((state) => state.editing);
  return (
    <aside className="nle-right nle-script-editor" aria-label="触发器编辑器">
      <div className="panel-head">
        <span className="panel-title">
          <span className="cn">触发器编辑</span>
        </span>
        <span className="panel-count mono">{editing ? editing.id : '未选择'}</span>
        <span className="spacer" />
        <span className="nle-script-hint">
          <Icon name="info" size={12} />
          {editing?.kind === 'combo' ? '组合参数 / 插槽' : '拾取地块时直接点画布'}
        </span>
      </div>
      <div className="nle-script-editor-body">
        {editing?.kind === 'combo' ? <ComboInstanceEditorHost /> : <MapTriggerEditorHost />}
      </div>
    </aside>
  );
}
