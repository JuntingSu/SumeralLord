// 组合版触发器工作区宿主：把老版 DOM 值编辑器指向组合 store，并挂载通用对话框。
import { useEffect } from 'react';
import { setValueEditorRoot } from '../legacy/valueeditor';
import { setActiveTriggerEnv } from '../trigger/components/valueEditorBridge';
import { TriggerDialogs } from '../trigger/components/TriggerDialogs';
import { BoolValueEditorHost } from '../trigger/components/BoolValueEditorHost';
import type { ComboWorkspace } from './combo-store';

export function ComboWorkspaceHost({ workspace }: { workspace: ComboWorkspace }) {
  useEffect(() => {
    const root = document.querySelector('.new-map-editor');
    setValueEditorRoot(root);
    setActiveTriggerEnv({
      store: workspace.store,
      runtime: workspace.runtime,
      map: null,
      terrainMeta: {},
      relaxed: true,
    });
    return () => {
      root?.querySelectorAll('.trg-value-overlay').forEach((el) => el.remove());
      setValueEditorRoot(null);
      setActiveTriggerEnv(null);
    };
  }, [workspace]);

  return (
    <>
      <TriggerDialogs />
      <BoolValueEditorHost />
    </>
  );
}
