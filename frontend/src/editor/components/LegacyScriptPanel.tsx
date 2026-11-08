// 旧版触发器脚本编辑器宿主：DOM 结构与 mapeditor/index.html 完全一致，
// 逻辑直接运行 frontend/src/editor/legacy/scripteditor.js（由旧文件原样转换而来）。
import { useEffect } from 'react';
import { createScriptEditor, type LegacyScriptEditor } from '../legacy/scripteditor';
import { setValueEditorRoot } from '../legacy/valueeditor';
import * as MapConst from '../core/constants';
import { useEditorStore } from '../store/editorStore';

let current: LegacyScriptEditor | null = null;
const uiCallbacks = new Set<() => void>();

export function getLegacyScriptEditor(): LegacyScriptEditor | null {
  return current;
}

export function LegacyScriptPanel() {
  const map = useEditorStore((s) => s.map);
  const ready = !!map;
  useEffect(() => {
    if (!ready) return;
    const root = document.querySelector('.new-map-editor') as HTMLElement | null;
    setValueEditorRoot(root);
    const statusMsg = (message: string, kind?: string): void =>
      useEditorStore.getState().setStatus(message, kind === 'error' ? 'error' : 'ok');
    const editorAdapter = {
      getState: () => {
        const s = useEditorStore.getState();
        return { map: s.map, id: s.editorId, tool: s.tool };
      },
      commit: (fn: (map: unknown) => void) => {
        useEditorStore.getState().commit(fn as never);
      },
      setTool: (tool: string) => useEditorStore.getState().setTool(tool as never),
      onUI: (fn: () => void) => {
        uiCallbacks.add(fn);
      },
    };
    const instance = createScriptEditor(editorAdapter, MapConst, statusMsg);
    current = instance;
    const unsub = useEditorStore.subscribe((s, prev) => {
      if (s.mapVersion !== prev.mapVersion || s.editorId !== prev.editorId) {
        uiCallbacks.forEach((fn) => fn());
      }
    });
    return () => {
      unsub();
      instance.destroy();
      uiCallbacks.clear();
      current = null;
    };
  }, [ready]);

  if (!ready) return null;
  return (
    <>
      <h3>脚本</h3>
      <p className="hint" id="trg-empty">
        在右侧「触发器」标签中新建或点击「编辑」，回到这里搭建条件与效果。
      </p>
      <div id="trg-editor" hidden>
        <div className="trg-editing" id="trg-editing"></div>
        <div className="trg-toolbar">
          <select id="trg-kind" title="组件类别">
            <option value="condition">条件</option>
            <option value="effect">效果</option>
            <option value="value">值</option>
          </select>
          <select id="trg-op" title="当前类别下的合法条目"></select>
          <button id="btn-trg-add" title="添加条件/效果组件，或创建游离值组件">
            ＋
          </button>
        </div>
        <div className="trg-scroll">
          <div id="trg-e" className="trg-e">
            <div className="trg-arm" data-arm="cond">
              <span className="trg-arm-label">当</span>
              <div className="trg-row" id="trg-cond-row" data-drop="cond"></div>
            </div>
            <div className="trg-arm" data-arm="effect">
              <div className="trg-arm-head">
                <span className="trg-arm-label">则</span>
                <select id="trg-once-mode" className="trg-once-select" title="一次性 / 可重复使用">
                  <option value="once">一次性</option>
                  <option value="repeat">可重复使用</option>
                </select>
                <span className="trg-delay">
                  <span className="trg-delay-label" title="整条触发器的效果在延迟到期后一起执行">
                    延迟
                  </span>
                  <select id="trg-delay-unit" title="延迟单位">
                    <option value="">无延迟</option>
                    <option value="intent">意图</option>
                    <option value="turn">回合</option>
                    <option value="round">轮次</option>
                  </select>
                  <input id="trg-delay-amount" type="number" min={1} step={1} defaultValue={1} title="延迟数量" disabled />
                </span>
              </div>
              <div className="trg-row" id="trg-eff-row" data-drop="eff"></div>
            </div>
          </div>
          <div id="trg-free" className="trg-free" hidden>
            <span className="trg-free-label">游离组件</span>
            <div className="trg-row" id="trg-free-row" data-drop="free"></div>
          </div>
          <div id="trg-free-values" className="trg-free" hidden>
            <span className="trg-free-label">游离值组件</span>
            <div className="trg-row" id="trg-free-value-row"></div>
          </div>
        </div>
        <p className="hint" id="trg-hint"></p>
        <div className="trg-footer">
          <button id="btn-trg-cancel">取消</button>
          <button id="btn-trg-submit" className="primary">
            提交
          </button>
        </div>
      </div>
    </>
  );
}
