// 中央：画布工具栏、画布舞台、状态条、尺寸 popover。
import { EditorCanvas } from '../components/EditorCanvas';
import type { MapFileData } from '@dl/shared';
import { OWNER_LABELS } from '../core/constants';
import { terrainLabel } from '../core/terrain-display';
import type { TerrainMetaMap } from '../core/terrain-display';
import { useEditorStore } from '../store/editorStore';
import { Icon } from '../trigger/macro-editor/Icon';

interface Props {
  map: MapFileData | null;
  mapVersion: number;
  terrainMeta: TerrainMetaMap;
  mode: 'edit' | 'script';
  onMode: (mode: 'edit' | 'script') => void;
  onOpenSize: () => void;
  triggerCount: number;
  mobile: boolean;
}

function seatOf(map: MapFileData | null, seat: number): string {
  return map?.player_list.find((player) => player.seat === seat)?.name ?? '?';
}

export function CanvasStage({ map, mapVersion, terrainMeta, mode, onMode, onOpenSize, triggerCount, mobile }: Props) {
  const tool = useEditorStore((state) => state.tool);
  const setTool = useEditorStore((state) => state.setTool);
  const view = useEditorStore((state) => state.view);
  const setView = useEditorStore((state) => state.setView);
  const hover = useEditorStore((state) => state.hover);
  const undo = useEditorStore((state) => state.undo);
  const redo = useEditorStore((state) => state.redo);
  void mapVersion;

  const zoom = (factor: number): void => {
    const next = Math.max(0.2, Math.min(8, view.zoom * factor));
    setView({ zoom: next });
  };
  const fit = (): void => setView({ zoom: 1, panX: 0, panY: 0 });

  let hoverText = '悬停地块查看行 / 列 / 地形 / 归属 / 兵力';
  if (map && hover >= 0 && map.battlefield[hover]) {
    const tile = map.battlefield[hover];
    const r = Math.floor(hover / map.column) + 1;
    const c = (hover % map.column) + 1;
    const owner =
      tile[1] >= 1 && tile[1] <= 127
        ? `P${tile[1]} ${seatOf(map, tile[1])}`
        : OWNER_LABELS[tile[1]] ?? String(tile[1]);
    hoverText = `行 ${r} · 列 ${c} · idx ${hover}   ${terrainLabel(tile[0], terrainMeta)} · ${owner} · 兵力 ${tile[2]}`;
  }

  return (
    <section className="nle-center" aria-label="地图画布">
      <div className="nle-canvas-toolbar">
        {mode === 'script' ? (
          <span className="nle-pick-badge" title="点击地块拾取到触发器参数；正在拾取时可按 Esc 取消">
            <Icon name="target" size={13} />
            拾取地块
            <span className="nle-pick-hint">点击画布选择位置</span>
          </span>
        ) : (
          <div className="seg nle-tool-seg">
            <button
              type="button"
              className={tool === 'pan' ? 'on' : ''}
              title="单击地块按当前画笔落笔；按住拖动平移地图"
              onClick={() => setTool('pan')}
            >
              <Icon name="pointer" size={13} />
              <span>点击</span>
            </button>
            <button
              type="button"
              className={tool === 'paint' ? 'on' : ''}
              title="连续涂刷（右键拖动平移）"
              onClick={() => setTool('paint')}
            >
              <Icon name="brush" size={13} />
              <span>画笔</span>
            </button>
          </div>
        )}

        <span className="spacer" />

        <div className="nle-zoom" role="group" aria-label="缩放">
          <button type="button" className="icon-btn" title="缩小" aria-label="缩小" onClick={() => zoom(1 / 1.2)}>
            <Icon name="zoom-out" size={15} />
          </button>
          <button type="button" className="nle-zoom-value mono" title="重置为 100%" onClick={fit}>
            {Math.round(view.zoom * 100)}%
          </button>
          <button type="button" className="icon-btn" title="放大" aria-label="放大" onClick={() => zoom(1.2)}>
            <Icon name="zoom-in" size={15} />
          </button>
          <button type="button" className="icon-btn" title="适配画布" aria-label="适配画布" onClick={fit}>
            <Icon name="fit" size={15} />
          </button>
        </div>

        <button
          type="button"
          className="btn sm"
          onClick={onOpenSize}
          title="调整画布尺寸"
        >
          <Icon name="grid" size={13} />
          <span className="lbl">
            尺寸 {map?.row ?? 0}×{map?.column ?? 0}
          </span>
        </button>

        <button
          type="button"
          className={`btn sm nle-mode-btn${mode === 'script' ? ' on' : ''}`}
          title={mode === 'script' ? '返回绘制' : '编辑地图触发器'}
          onClick={() => onMode(mode === 'script' ? 'edit' : 'script')}
        >
          <Icon name="effect" size={13} />
          <span className="lbl">剧本</span>
          <span className="panel-count">{triggerCount}</span>
        </button>
      </div>

      <div className={`nle-stage${mode === 'script' ? ' is-script' : ''}`}>
        <EditorCanvas>
          {mobile ? (
            <>
              <div className="nle-mobile-tools">
                <button
                  type="button"
                  className={tool === 'pan' ? 'on' : ''}
                  title="点击"
                  aria-label="点击"
                  onClick={() => setTool('pan')}
                >
                  <Icon name="pointer" size={17} />
                </button>
                <button
                  type="button"
                  className={tool === 'paint' ? 'on' : ''}
                  title="画笔"
                  aria-label="画笔"
                  onClick={() => setTool('paint')}
                >
                  <Icon name="brush" size={17} />
                </button>
                <button type="button" title="撤销" aria-label="撤销" onClick={undo}>
                  <Icon name="undo" size={17} />
                </button>
                <button type="button" title="重做" aria-label="重做" onClick={redo}>
                  <Icon name="redo" size={17} />
                </button>
              </div>
              <div className="nle-mobile-zoom">
                <button type="button" aria-label="缩小" onClick={() => zoom(1 / 1.2)}>
                  <Icon name="zoom-out" size={16} />
                </button>
                <button type="button" aria-label="放大" onClick={() => zoom(1.2)}>
                  <Icon name="zoom-in" size={16} />
                </button>
                <button type="button" aria-label="适配画布" onClick={fit}>
                  <Icon name="fit" size={16} />
                </button>
              </div>
            </>
          ) : null}
        </EditorCanvas>
      </div>

      <footer className="nle-statusbar">
        <span className={`nle-hover${map && hover >= 0 ? ' is-live' : ''}`}>{hoverText}</span>
        <span className="spacer" />
        <span className="nle-status-fact mono">
          {map?.row ?? 0}×{map?.column ?? 0}
        </span>
        <span className="nle-status-sep" />
        <span className="nle-status-fact mono">{map?.player_num ?? 0} 势力</span>
        <span className="nle-status-sep" />
        <span className="nle-status-fact mono">{triggerCount} 触发器</span>
        <span className="nle-status-sep" />
        <span className="nle-status-fact mono">{Math.round(view.zoom * 100)}%</span>
      </footer>
    </section>
  );
}
