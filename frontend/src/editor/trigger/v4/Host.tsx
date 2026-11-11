// P5 v4 工作区宿主：地图载入时初始化草稿/文件夹状态。
import { useEffect } from 'react';
import { useEditorStore } from '../../store/editorStore';
import { useTriggerWorkspace } from './store';
import '../trigger.css';

export function TriggerWorkspaceHostV4() {
  const map = useEditorStore((state) => state.map);
  const initForMap = useTriggerWorkspace((state) => state.initForMap);

  useEffect(() => {
    if (map) initForMap();
  }, [map, initForMap]);

  return null;
}
