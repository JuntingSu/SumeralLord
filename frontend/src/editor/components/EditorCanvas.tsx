// 主画布：命令式绘制 + 旧编辑器同款鼠标/触摸/滚轮交互。
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { MapFileData } from '@dl/shared';
import { OWNER_LABELS, TERRAIN_LABELS } from '../core/constants';
import { centerOf, computeLayout, pickIndex } from '../canvas/geometry';
import { draw, onSpriteReady, preloadAllFlags } from '../canvas/renderer';
import { useEditorStore } from '../store/editorStore';
import { useTriggerWorkspace } from '../trigger/workspace-store';

const PAN_CLICK_SLOP = 4;
const SQRT3 = Math.sqrt(3);

interface TooltipState {
  visible: boolean;
  x: number;
  y: number;
  html: string;
}

function seatName(map: MapFileData, seat: number): string {
  const p = map.player_list.find((x) => x.seat === seat);
  return p ? p.name : '?';
}

export function EditorCanvas({ children }: { children?: ReactNode }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const cssRef = useRef({ w: 0, h: 0 });
  const [tooltip, setTooltip] = useState<TooltipState>({ visible: false, x: 0, y: 0, html: '' });

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const wrapEl = wrap as HTMLDivElement;
    const canvasEl = canvas as HTMLCanvasElement;
    const ctxEl = ctx as CanvasRenderingContext2D;

    preloadAllFlags();
    const offSprite = onSpriteReady(() => render());
    let raf = 0;

    function render(): void {
      const s = useEditorStore.getState();
      if (!s.map || !cssRef.current.w) return;
      const layout = draw(ctx as CanvasRenderingContext2D, cssRef.current.w, cssRef.current.h, s.map, s.view, {
        hover: s.hover,
      });
      if (s.hover >= 0 && s.map.battlefield[s.hover]) {
        const tile = s.map.battlefield[s.hover];
        const r = Math.floor(s.hover / s.map.column);
        const c = s.hover % s.map.column;
        const ownerText =
          tile[1] >= 1 && tile[1] <= 127
            ? `势力 ${tile[1]}（${seatName(s.map, tile[1])}）`
            : (OWNER_LABELS[tile[1]] ?? String(tile[1]));
        const { cx, cy } = centerOf(s.hover, s.map.column, layout);
        const rect = wrapEl.getBoundingClientRect();
        let tx = cx - rect.left + 14;
        let ty = cy - rect.top - (tipRef.current?.offsetHeight ?? 0) - 10;
        if (ty < 4) ty = cy - rect.top + 14;
        setTooltip({
          visible: true,
          x: tx,
          y: ty,
          html: `行 ${r + 1} · 列 ${c + 1} · idx ${s.hover}<br>地形：${
            TERRAIN_LABELS[tile[0]] ?? tile[0]
          }<br>归属：${ownerText}<br>兵力：${tile[2]}`,
        });
      } else if (tipVisibleRef.current) {
        setTooltip((t) => ({ ...t, visible: false }));
      }
    }
    const tipVisibleRef = { current: false };
    // 用订阅同步 tooltip 可见性，避免闭包引用旧 state
    tipVisibleRef.current = false;
    const unsubTooltip = useEditorStore.subscribe((s) => {
      tipVisibleRef.current = s.hover >= 0;
    });

    function fitCanvas(): void {
      const dpr = window.devicePixelRatio || 1;
      const rect = wrapEl.getBoundingClientRect();
      cssRef.current = { w: rect.width, h: rect.height };
      canvasEl.width = Math.round(rect.width * dpr);
      canvasEl.height = Math.round(rect.height * dpr);
      canvasEl.style.width = `${rect.width}px`;
      canvasEl.style.height = `${rect.height}px`;
      ctxEl.setTransform(dpr, 0, 0, dpr, 0, 0);
      render();
    }

    const ro = new ResizeObserver(fitCanvas);
    ro.observe(wrap);
    window.addEventListener('resize', fitCanvas);
    const unsubRender = useEditorStore.subscribe((s, prev) => {
      if (s.mapVersion !== prev.mapVersion || s.view !== prev.view || s.hover !== prev.hover) {
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(render);
      }
    });
    fitCanvas();

    // ---------- 交互状态 ----------
    let mouseDown = false;
    let panning = false;
    let panMoved = false;
    let panStartX = 0;
    let panStartY = 0;
    let panTapIndex = -1;
    let lastX = 0;
    let lastY = 0;
    let pinch: { midX: number; midY: number; dist: number; zoom: number; panX: number; panY: number } | null = null;

    function indexAt(clientX: number, clientY: number): number {
      const s = useEditorStore.getState();
      if (!s.map || !cssRef.current.w) return -1;
      const rect = canvasEl.getBoundingClientRect();
      const x = clientX - rect.left;
      const y = clientY - rect.top;
      const layout = computeLayout(
        s.map.column,
        s.map.row,
        cssRef.current.w,
        cssRef.current.h,
        s.view.zoom,
        s.view.panX,
        s.view.panY,
      );
      return pickIndex(x, y, s.map.column, s.map.row, layout);
    }

    function downAt(clientX: number, clientY: number): void {
      const s = useEditorStore.getState();
      if (!s.map) return;
      if (s.tool === 'script') {
        useTriggerWorkspace.getState().handleBoardClick(indexAt(clientX, clientY));
        return;
      }
      if (s.tool !== 'paint') {
        if (s.tool === 'pan') {
          panning = true;
          panMoved = false;
          panStartX = clientX;
          panStartY = clientY;
          panTapIndex = indexAt(clientX, clientY);
          lastX = clientX;
          lastY = clientY;
        }
        return;
      }
      const idx = indexAt(clientX, clientY);
      if (idx < 0) return;
      mouseDown = true;
      s.paintStart(idx);
    }

    function moveTo(clientX: number, clientY: number): void {
      const s = useEditorStore.getState();
      if (!s.map) return;
      if (panning) {
        if (!panMoved && Math.hypot(clientX - panStartX, clientY - panStartY) > PAN_CLICK_SLOP) {
          panMoved = true;
        }
        const dx = clientX - lastX;
        const dy = clientY - lastY;
        lastX = clientX;
        lastY = clientY;
        s.setView({ panX: s.view.panX + dx, panY: s.view.panY + dy });
        return;
      }
      const idx = indexAt(clientX, clientY);
      if (mouseDown) {
        if (idx >= 0) s.paintDrag(idx);
      } else {
        s.setHover(idx);
      }
    }

    function upNow(): void {
      const s = useEditorStore.getState();
      if (mouseDown) {
        mouseDown = false;
        s.paintEnd();
      }
      if (panning && !panMoved && panTapIndex >= 0) s.paintTap(panTapIndex);
      panning = false;
      panMoved = false;
      panTapIndex = -1;
    }

    function onMouseDown(e: MouseEvent): void {
      if (!useEditorStore.getState().map) return;
      e.preventDefault();
      if (e.button === 1 || e.button === 2) {
        panning = true;
        panMoved = true;
        panTapIndex = -1;
        lastX = e.clientX;
        lastY = e.clientY;
        return;
      }
      downAt(e.clientX, e.clientY);
    }
    const onMouseMove = (e: MouseEvent): void => moveTo(e.clientX, e.clientY);
    const onMouseLeave = (): void => {
      mouseDown = false;
      panning = false;
      panMoved = false;
      panTapIndex = -1;
      const s = useEditorStore.getState();
      if (s.hover !== -1) s.setHover(-1);
    };
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault();
      const s = useEditorStore.getState();
      if (!s.map) return;
      const rect = canvasEl.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      const layout = computeLayout(
        s.map.column,
        s.map.row,
        cssRef.current.w,
        cssRef.current.h,
        s.view.zoom,
        s.view.panX,
        s.view.panY,
      );
      const newZoom = Math.max(0.2, Math.min(8, s.view.zoom * factor));
      const baseSize = layout.size / s.view.zoom;
      const wx = (px - layout.offX) / s.view.zoom;
      const wy = (py - layout.offY) / s.view.zoom;
      const totalW1 = SQRT3 * (s.map.column + 0.5) * baseSize * newZoom;
      const totalH1 = (2 + 1.5 * (s.map.row - 1)) * baseSize * newZoom;
      const offX1 = px - wx * newZoom;
      const offY1 = py - wy * newZoom;
      s.setView({
        zoom: newZoom,
        panX: offX1 - (cssRef.current.w - totalW1) / 2,
        panY: offY1 - (cssRef.current.h - totalH1) / 2,
      });
    };
    const onTouchStart = (e: TouchEvent): void => {
      e.preventDefault();
      if (e.touches.length === 1) {
        pinch = null;
        downAt(e.touches[0].clientX, e.touches[0].clientY);
      } else if (e.touches.length === 2) {
        panTapIndex = -1;
        upNow();
        const s = useEditorStore.getState();
        pinch = {
          midX: (e.touches[0].clientX + e.touches[1].clientX) / 2,
          midY: (e.touches[0].clientY + e.touches[1].clientY) / 2,
          dist: Math.hypot(
            e.touches[0].clientX - e.touches[1].clientX,
            e.touches[0].clientY - e.touches[1].clientY,
          ),
          zoom: s.view.zoom,
          panX: s.view.panX,
          panY: s.view.panY,
        };
      }
    };
    const onTouchMove = (e: TouchEvent): void => {
      e.preventDefault();
      if (pinch && e.touches.length === 2) {
        const s = useEditorStore.getState();
        const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
        const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
        const dist = Math.hypot(
          e.touches[0].clientX - e.touches[1].clientX,
          e.touches[0].clientY - e.touches[1].clientY,
        );
        s.setView({
          zoom: Math.max(0.2, Math.min(8, pinch.zoom * (dist / pinch.dist))),
          panX: pinch.panX + (midX - pinch.midX),
          panY: pinch.panY + (midY - pinch.midY),
        });
      } else if (e.touches.length === 1) {
        moveTo(e.touches[0].clientX, e.touches[0].clientY);
      }
    };
    const onTouchEnd = (e: TouchEvent): void => {
      e.preventDefault();
      if (e.touches.length === 0) {
        pinch = null;
        upNow();
      }
    };

    canvasEl.addEventListener('mousedown', onMouseDown);
    canvasEl.addEventListener('mousemove', onMouseMove);
    canvasEl.addEventListener('mouseleave', onMouseLeave);
    canvasEl.addEventListener('wheel', onWheel, { passive: false });
    canvasEl.addEventListener('touchstart', onTouchStart, { passive: false });
    canvasEl.addEventListener('touchmove', onTouchMove, { passive: false });
    canvasEl.addEventListener('touchend', onTouchEnd, { passive: false });
    canvasEl.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('mouseup', upNow);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      unsubRender();
      unsubTooltip();
      offSprite();
      window.removeEventListener('resize', fitCanvas);
      window.removeEventListener('mouseup', upNow);
      canvasEl.removeEventListener('mousedown', onMouseDown);
      canvasEl.removeEventListener('mousemove', onMouseMove);
      canvasEl.removeEventListener('mouseleave', onMouseLeave);
      canvasEl.removeEventListener('wheel', onWheel);
      canvasEl.removeEventListener('touchstart', onTouchStart);
      canvasEl.removeEventListener('touchmove', onTouchMove);
      canvasEl.removeEventListener('touchend', onTouchEnd);
    };
  }, []);

  return (
    <section id="canvas-wrap" ref={wrapRef}>
      <canvas id="board" ref={canvasRef} />
      <div id="tooltip" hidden={!tooltip.visible} style={{ left: tooltip.x, top: tooltip.y }} ref={tipRef}>
        <span dangerouslySetInnerHTML={{ __html: tooltip.html }} />
      </div>
      {children}
    </section>
  );
}
