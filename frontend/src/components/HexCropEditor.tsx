// 可复用的图片裁剪器：上传/拖拽图片 → 缩放平移 → 确认后输出 PNG data URL。
// 默认尖顶六边形 192×216（地形/皮肤）；shape='rect' 时输出 4:3 矩形（组合附图）。
import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type PointerEvent,
  type WheelEvent,
} from 'react';
import {
  HEX_OUTPUT_HEIGHT,
  HEX_OUTPUT_RADIUS,
  HEX_OUTPUT_WIDTH,
  RECT_OUTPUT_ASPECT,
  RECT_OUTPUT_HEIGHT,
  RECT_OUTPUT_WIDTH,
  drawCheckerboard,
  fitImageToHex,
  fitImageToRect,
  hexPath,
  previewHexRadius,
  previewRect,
  renderHexCrop,
  renderRectCrop,
  type CropRect,
} from '../lib/hexCrop';

interface Props {
  /** 编辑已有贴图时的初始图（static URL 或 data URL） */
  initialSrc?: string | null;
  onConfirm: (dataUrl: string) => void;
  onCancel?: () => void;
  confirmLabel?: string;
  /** 皮肤工坊用 true；地形贴图默认 false */
  innerStroke?: boolean;
  /** 默认 hex（地形/皮肤）；rect = 4:3 矩形（组合附图） */
  shape?: 'hex' | 'rect';
  /** 矩形裁切比例，默认 4:3 */
  aspect?: number;
  outputWidth?: number;
  outputHeight?: number;
  outputHexRadius?: number;
  className?: string;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / 1048576).toFixed(1) + ' MB';
}

export function HexCropEditor({
  initialSrc,
  onConfirm,
  onCancel,
  confirmLabel = '确认裁剪',
  innerStroke = false,
  shape = 'hex',
  aspect = RECT_OUTPUT_ASPECT,
  outputWidth,
  outputHeight,
  outputHexRadius = HEX_OUTPUT_RADIUS,
  className = '',
}: Props) {
  const rectMode = shape === 'rect';
  const resolvedOutputWidth =
    outputWidth ?? (rectMode ? RECT_OUTPUT_WIDTH : HEX_OUTPUT_WIDTH);
  const resolvedOutputHeight =
    outputHeight ?? (rectMode ? RECT_OUTPUT_HEIGHT : HEX_OUTPUT_HEIGHT);
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [fileName, setFileName] = useState('');
  const [fileInfo, setFileInfo] = useState('');
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [zoomText, setZoomText] = useState('100%');
  const [containerSize, setContainerSize] = useState({ w: 0, h: 0 });
  const [error, setError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);

  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  /** 最近一次预览渲染的几何：导出必须用用户看到的那一帧 */
  const previewGeomRef = useRef<{
    w: number;
    h: number;
    hexR: number;
    rect: CropRect | null;
  }>({ w: 0, h: 0, hexR: 60, rect: null });
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const pinchRef = useRef<{ dist: number; scale: number; midX: number; midY: number } | null>(null);

  const hexR = previewHexRadius(containerSize.w, containerSize.h);

  // 容器尺寸跟踪
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => setContainerSize({ w: el.clientWidth, h: el.clientHeight });
    update();
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(update);
      ro.observe(el);
    }
    window.addEventListener('resize', update);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', update);
    };
  }, []);

  const fitImage = () => {
    if (!img) return;
    const { w, h } = containerSize;
    if (w === 0 || h === 0) return;
    const next = rectMode
      ? fitImageToRect(img, previewRect(w, h, aspect))
      : fitImageToHex(img, w, h, hexR);
    setScale(next.scale);
    setOffset(next.offset);
  };

  // 新图/容器尺寸变化时重置取景（容器尺寸只随窗口变化，不覆盖用户缩放）
  useEffect(() => {
    if (!img || containerSize.w === 0 || containerSize.h === 0) return;
    fitImage();
  }, [img, containerSize, rectMode, aspect]);

  // 初始图（编辑已有贴图）
  useEffect(() => {
    if (!initialSrc) return;
    let alive = true;
    const ni = new Image();
    ni.onload = () => {
      if (!alive) return;
      setImg(ni);
      setFileName('当前贴图');
      setFileInfo(`${ni.naturalWidth}×${ni.naturalHeight}`);
      setError(null);
    };
    ni.onerror = () => {
      if (alive) setError('当前贴图加载失败，请重新上传');
    };
    ni.src = initialSrc;
    return () => {
      alive = false;
    };
  }, [initialSrc]);

  // 预览：棋盘底 + 图片 + 六边形/矩形遮罩与边框
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const { w, h } = containerSize;
    if (w === 0 || h === 0) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    canvas.style.width = w + 'px';
    canvas.style.height = h + 'px';
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    drawCheckerboard(ctx, 0, 0, w, h);
    if (img) {
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, offset.x, offset.y, img.naturalWidth * scale, img.naturalHeight * scale);
    }
    const rect = rectMode ? previewRect(w, h, aspect) : null;
    previewGeomRef.current = { w, h, hexR, rect };
    ctx.beginPath();
    ctx.rect(0, 0, w, h);
    if (rect) {
      ctx.rect(rect.x, rect.y, rect.w, rect.h);
    } else {
      hexPath(ctx, w / 2, h / 2, hexR);
    }
    ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
    ctx.fill('evenodd');
    ctx.beginPath();
    if (rect) {
      ctx.rect(rect.x, rect.y, rect.w, rect.h);
    } else {
      hexPath(ctx, w / 2, h / 2, hexR);
    }
    ctx.strokeStyle = '#4a9eff';
    ctx.lineWidth = 2;
    ctx.stroke();
    if (rect) {
      ctx.strokeStyle = 'rgba(74, 158, 255, 0.25)';
      ctx.lineWidth = 1;
      for (let i = 1; i <= 2; i++) {
        ctx.beginPath();
        ctx.moveTo(rect.x + (rect.w * i) / 3, rect.y);
        ctx.lineTo(rect.x + (rect.w * i) / 3, rect.y + rect.h);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(rect.x, rect.y + (rect.h * i) / 3);
        ctx.lineTo(rect.x + rect.w, rect.y + (rect.h * i) / 3);
        ctx.stroke();
      }
    } else {
      ctx.fillStyle = '#4a9eff';
      for (let i = 0; i < 6; i++) {
        const a = -Math.PI / 2 + (i * Math.PI) / 3;
        ctx.beginPath();
        ctx.arc(w / 2 + hexR * Math.cos(a), h / 2 + hexR * Math.sin(a), 3.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    setZoomText(Math.round(scale * 100) + '%');
  }, [img, scale, offset, containerSize, hexR, rectMode, aspect]);

  const applyZoom = (factor: number, mx?: number, my?: number) => {
    if (!img) return;
    const { w, h } = containerSize;
    const old = scale;
    const s = Math.max(0.01, Math.min(50, scale * factor));
    const ratio = s / old;
    const px = mx !== undefined ? mx : w / 2;
    const py = my !== undefined ? my : h / 2;
    setScale(s);
    setOffset({ x: px - (px - offset.x) * ratio, y: py - (py - offset.y) * ratio });
  };

  const loadImageFile = (file: File) => {
    if (!file.type.startsWith('image/')) {
      setError('请上传图片文件');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const ni = new Image();
      ni.onload = () => {
        setImg(ni);
        setFileName(file.name);
        setFileInfo(`${formatSize(file.size)} · ${ni.naturalWidth}×${ni.naturalHeight}`);
        setError(null);
      };
      ni.onerror = () => setError('图片加载失败，请尝试其他格式');
      ni.src = reader.result as string;
    };
    reader.onerror = () => setError('文件读取失败');
    reader.readAsDataURL(file);
  };

  const onFileInput = (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (f) loadImageFile(f);
    e.target.value = '';
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const f = e.dataTransfer.files[0];
    if (f) loadImageFile(f);
  };

  const onPointerDown = (e: PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture?.(e.pointerId);
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointersRef.current.size === 2) {
      const [a, b] = [...pointersRef.current.values()];
      pinchRef.current = {
        dist: Math.hypot(b.x - a.x, b.y - a.y),
        scale,
        midX: (a.x + b.x) / 2,
        midY: (a.y + b.y) / 2,
      };
    }
  };

  const onPointerMove = (e: PointerEvent<HTMLCanvasElement>) => {
    const p = pointersRef.current.get(e.pointerId);
    if (!p) return;
    if (pointersRef.current.size === 1) {
      pinchRef.current = null;
      const dx = e.clientX - p.x;
      const dy = e.clientY - p.y;
      setOffset((o) => ({ x: o.x + dx, y: o.y + dy }));
      p.x = e.clientX;
      p.y = e.clientY;
    } else if (pointersRef.current.size === 2 && pinchRef.current) {
      const [a, b] = [...pointersRef.current.values()];
      const dist = Math.hypot(b.x - a.x, b.y - a.y);
      if (dist > 0 && pinchRef.current.dist > 0) {
        const rect = e.currentTarget.getBoundingClientRect();
        applyZoom(
          dist / pinchRef.current.dist,
          pinchRef.current.midX - rect.left,
          pinchRef.current.midY - rect.top,
        );
      }
      p.x = e.clientX;
      p.y = e.clientY;
    }
  };

  const endPointer = (e: PointerEvent<HTMLCanvasElement>) => {
    pointersRef.current.delete(e.pointerId);
    if (pointersRef.current.size < 2) pinchRef.current = null;
  };

  const onWheel = (e: WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    applyZoom(e.deltaY < 0 ? 1.1 : 1 / 1.1, e.clientX - rect.left, e.clientY - rect.top);
  };

  const confirm = () => {
    if (!img) return;
    const { w, h, hexR: previewR, rect } = previewGeomRef.current;
    const canvas = document.createElement('canvas');
    canvas.width = resolvedOutputWidth;
    canvas.height = resolvedOutputHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    if (rectMode) {
      if (!rect) return;
      renderRectCrop(
        ctx,
        img,
        { scale, offset, rect },
        { width: resolvedOutputWidth, height: resolvedOutputHeight },
      );
    } else {
      renderHexCrop(
        ctx,
        img,
        { scale, offset, viewW: w, viewH: h, hexR: previewR },
        {
          width: resolvedOutputWidth,
          height: resolvedOutputHeight,
          hexRadius: outputHexRadius,
          innerStroke,
        },
      );
    }
    onConfirm(canvas.toDataURL('image/png'));
  };

  return (
    <div className={`flex min-h-0 flex-col gap-2 ${className}`}>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => document.getElementById('hex-crop-file-input')?.click()}
          className="rounded bg-slate-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-600"
        >
          📁 上传图片
        </button>
        <input
          id="hex-crop-file-input"
          type="file"
          accept="image/*"
          className="hidden"
          onChange={onFileInput}
        />
        {fileName ? (
          <span className="min-w-0 flex-1 truncate text-xs text-slate-400">
            {fileName} · {fileInfo}
          </span>
        ) : (
          <span className="text-xs text-slate-500">支持拖拽图片到画布区域</span>
        )}
        <span className="text-xs text-slate-500">{zoomText}</span>
        <button
          type="button"
          onClick={() => applyZoom(1.1)}
          className="rounded bg-slate-800 px-2 py-1 text-sm text-slate-300 hover:bg-slate-700"
          aria-label="放大"
        >
          ＋
        </button>
        <button
          type="button"
          onClick={() => applyZoom(1 / 1.1)}
          className="rounded bg-slate-800 px-2 py-1 text-sm text-slate-300 hover:bg-slate-700"
          aria-label="缩小"
        >
          －
        </button>
        <button
          type="button"
          onClick={fitImage}
          className="rounded bg-slate-800 px-2 py-1 text-xs text-slate-300 hover:bg-slate-700"
        >
          适应
        </button>
      </div>

      <div
        ref={containerRef}
        className={`relative min-h-64 flex-1 overflow-hidden rounded-lg border ${
          dragOver ? 'border-emerald-500' : 'border-slate-700'
        } bg-slate-950`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={onDrop}
      >
        <canvas
          ref={canvasRef}
          className="block h-full w-full touch-none"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endPointer}
          onPointerCancel={endPointer}
          onWheel={onWheel}
        />
        {!img ? (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-slate-500">
            上传或拖入一张图片开始裁剪
          </div>
        ) : null}
      </div>

      {error ? <p className="text-sm text-red-300">{error}</p> : null}

      <div className="flex items-center justify-end gap-2">
        {onCancel ? (
          <button
            type="button"
            onClick={onCancel}
            className="rounded bg-slate-700 px-4 py-2 text-sm text-slate-200 hover:bg-slate-600"
          >
            取消
          </button>
        ) : null}
        <button
          type="button"
          disabled={!img}
          onClick={confirm}
          className="rounded bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {confirmLabel}
        </button>
      </div>
    </div>
  );
}
