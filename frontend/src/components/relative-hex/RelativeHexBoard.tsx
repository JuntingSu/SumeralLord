// 通用相对坐标盘：半径 6 尖顶六边形，支持邻接双侧 / 单选 / 多选。
// 所有只存相对偏移；绝对坐标由调用方结合 anchor/geo 换算。
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import './relative-hex.css';

export interface RelativeOffset {
  dq: number;
  dr: number;
}

export interface RelativeHover {
  dq: number;
  dr: number;
  dist: number;
}

type Side = 'in' | 'out';

interface BaseProps {
  radius?: number;
  centerTexture?: string | null;
  centerColor?: string;
  centerTransparent?: boolean;
  showCoords?: boolean;
  readOnly?: boolean;
  className?: string;
  onHover?: (offset: RelativeHover | null) => void;
}

interface SidesProps extends BaseProps {
  mode: 'sides';
  value: { in: RelativeOffset[]; out: RelativeOffset[] };
  activeSides: Side[];
  onChange: (next: { in: RelativeOffset[]; out: RelativeOffset[] }) => void;
}

interface SingleProps extends BaseProps {
  mode: 'single';
  value: RelativeOffset | null;
  onChange: (next: RelativeOffset | null) => void;
}

interface MultiProps extends BaseProps {
  mode: 'multi';
  value: RelativeOffset[];
  onChange: (next: RelativeOffset[]) => void;
}

export type RelativeHexBoardProps = SidesProps | SingleProps | MultiProps;

const HEX_R = 26;
const SQRT3 = Math.sqrt(3);

function axialDist(q: number, r: number): number {
  return Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r));
}

function cellXY(q: number, r: number): { x: number; y: number } {
  return { x: HEX_R * SQRT3 * (q + r / 2), y: HEX_R * 1.5 * r };
}

function hexPoints(cx: number, cy: number, radius: number): string {
  const points: string[] = [];
  for (let i = 0; i < 6; i += 1) {
    const angle = -Math.PI / 2 + (i * Math.PI) / 3;
    points.push(
      `${(cx + radius * Math.cos(angle)).toFixed(2)},${(cy + radius * Math.sin(angle)).toFixed(2)}`,
    );
  }
  return points.join(' ');
}

function keyOf(q: number, r: number): string {
  return `${q},${r}`;
}

function sortOffsets(offsets: RelativeOffset[]): RelativeOffset[] {
  return [...offsets].sort((a, b) => (a.dq === b.dq ? a.dr - b.dr : a.dq - b.dq));
}

function offsetsToSet(offsets: readonly RelativeOffset[]): Set<string> {
  return new Set(offsets.map((offset) => keyOf(offset.dq, offset.dr)));
}

function setToOffsets(set: ReadonlySet<string>): RelativeOffset[] {
  return sortOffsets(
    [...set].map((key) => {
      const [dq, dr] = key.split(',').map(Number);
      return { dq, dr };
    }),
  );
}

export function RelativeHexBoard(props: RelativeHexBoardProps) {
  const {
    radius = 6,
    centerTexture = null,
    centerColor = '#4a5d3a',
    centerTransparent = false,
    showCoords = false,
    readOnly = false,
    className = '',
    onHover,
  } = props;
  const clipId = useId().replace(/:/g, '');
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragRef = useRef<'add' | 'remove' | null>(null);
  const lastRef = useRef<string | null>(null);
  const [kb, setKb] = useState({ q: 0, r: 0 });
  const [kbOn, setKbOn] = useState(false);

  const cells = useMemo(() => {
    const out: Array<{ q: number; r: number; x: number; y: number; dist: number }> = [];
    for (let q = -radius; q <= radius; q += 1) {
      for (let r = -radius; r <= radius; r += 1) {
        const dist = axialDist(q, r);
        if (dist > radius) continue;
        const p = cellXY(q, r);
        out.push({ q, r, x: p.x, y: p.y, dist });
      }
    }
    return out;
  }, [radius]);

  const viewBox = useMemo(() => {
    const width = HEX_R * SQRT3 * (radius + 0.5) * 2 + 36;
    const height = (HEX_R * 1.5 * radius + HEX_R) * 2 + 36;
    return `${-width / 2} ${-height / 2} ${width} ${height}`;
  }, [radius]);

  const inSet = useMemo(
    () => (props.mode === 'sides' ? offsetsToSet(props.value.in) : new Set<string>()),
    [props],
  );
  const outSet = useMemo(
    () => (props.mode === 'sides' ? offsetsToSet(props.value.out) : new Set<string>()),
    [props],
  );
  const multiSet = useMemo(
    () => (props.mode === 'multi' ? offsetsToSet(props.value) : new Set<string>()),
    [props],
  );
  const singleKey =
    props.mode === 'single' && props.value ? keyOf(props.value.dq, props.value.dr) : null;

  useEffect(() => {
    const stop = (): void => {
      dragRef.current = null;
      lastRef.current = null;
    };
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
    return () => {
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
    };
  }, []);

  const applyCell = (q: number, r: number, action: 'add' | 'remove'): void => {
    if (readOnly) return;
    if (q === 0 && r === 0 && props.mode === 'sides') return;
    const key = keyOf(q, r);
    if (props.mode === 'sides') {
      if (props.activeSides.length === 0) return;
      const nextIn = new Set(inSet);
      const nextOut = new Set(outSet);
      for (const side of props.activeSides) {
        const set = side === 'in' ? nextIn : nextOut;
        if (action === 'add') set.add(key);
        else set.delete(key);
      }
      props.onChange({ in: setToOffsets(nextIn), out: setToOffsets(nextOut) });
      return;
    }
    if (props.mode === 'single') {
      props.onChange(action === 'remove' ? null : { dq: q, dr: r });
      return;
    }
    const next = new Set(multiSet);
    if (action === 'add') next.add(key);
    else next.delete(key);
    props.onChange(setToOffsets(next));
  };

  const begin = (q: number, r: number): void => {
    if (readOnly) return;
    if (q === 0 && r === 0 && props.mode === 'sides') return;
    let action: 'add' | 'remove' = 'add';
    if (props.mode === 'sides') {
      if (props.activeSides.length === 0) return;
      const key = keyOf(q, r);
      action = props.activeSides.every((side) =>
        (side === 'in' ? inSet : outSet).has(key),
      )
        ? 'remove'
        : 'add';
    } else if (props.mode === 'multi') {
      action = multiSet.has(keyOf(q, r)) ? 'remove' : 'add';
    } else {
      action = singleKey === keyOf(q, r) ? 'remove' : 'add';
    }
    dragRef.current = action;
    lastRef.current = keyOf(q, r);
    applyCell(q, r, action);
  };

  const hoverCell = (q: number, r: number): void => {
    onHover?.({ dq: q, dr: r, dist: axialDist(q, r) });
    if (!dragRef.current) return;
    const key = keyOf(q, r);
    if (lastRef.current === key) return;
    lastRef.current = key;
    applyCell(q, r, dragRef.current);
  };

  const onPointerDown = (event: ReactPointerEvent<SVGGElement>, q: number, r: number): void => {
    if (readOnly) return;
    event.preventDefault();
    begin(q, r);
  };

  const onPointerMove = (event: ReactPointerEvent<SVGSVGElement>): void => {
    if (!dragRef.current) return;
    const target = document.elementFromPoint(event.clientX, event.clientY);
    const cell = target?.closest?.('.rhb-cell') as SVGGElement | null;
    if (!cell || !svgRef.current?.contains(cell)) return;
    hoverCell(Number(cell.dataset.q), Number(cell.dataset.r));
  };

  const onKeyDown = (event: ReactKeyboardEvent<SVGSVGElement>): void => {
    const moves: Record<string, [number, number]> = {
      ArrowRight: [1, 0],
      ArrowLeft: [-1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    };
    if (event.key === 'Home') {
      setKb({ q: 0, r: 0 });
      setKbOn(true);
      event.preventDefault();
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      if (props.mode !== 'sides' || kb.q !== 0 || kb.r !== 0) {
        const key = keyOf(kb.q, kb.r);
        const selected =
          props.mode === 'sides'
            ? props.activeSides.every((side) => (side === 'in' ? inSet : outSet).has(key))
            : props.mode === 'single'
              ? singleKey === key
              : multiSet.has(key);
        applyCell(kb.q, kb.r, selected ? 'remove' : 'add');
      }
      event.preventDefault();
      return;
    }
    const move = moves[event.key];
    if (!move) return;
    const next = { q: kb.q + move[0], r: kb.r + move[1] };
    if (axialDist(next.q, next.r) > radius) return;
    setKb(next);
    setKbOn(true);
    event.preventDefault();
  };

  const glyphFor = (q: number, r: number): { className: string; text: string } => {
    if (props.mode === 'sides') {
      if (q === 0 && r === 0) return { className: '', text: '' };
      const key = keyOf(q, r);
      const isIn = inSet.has(key);
      const isOut = outSet.has(key);
      if (isIn && isOut) return { className: 'is-both', text: '↕' };
      if (isIn) return { className: 'is-in', text: '↓' };
      if (isOut) return { className: 'is-out', text: '↑' };
      return { className: '', text: '' };
    }
    const selected =
      props.mode === 'single'
        ? singleKey === keyOf(q, r)
        : multiSet.has(keyOf(q, r));
    return selected ? { className: 'is-pick', text: '✓' } : { className: '', text: '' };
  };

  const kbPoint = cellXY(kb.q, kb.r);
  const centerFill = centerTexture
    ? undefined
    : centerTransparent
      ? 'rgba(255,255,255,.02)'
      : centerColor;

  return (
    <svg
      ref={svgRef}
      className={`rhb-board${showCoords ? ' show-coords' : ''}${className ? ` ${className}` : ''}`}
      viewBox={viewBox}
      role="application"
      tabIndex={0}
      aria-label={`相对坐标棋盘，半径 ${radius}；方向键移动，空格选择`}
      onPointerMove={onPointerMove}
      onPointerLeave={() => onHover?.(null)}
      onKeyDown={onKeyDown}
      onFocus={() => setKbOn(true)}
      onBlur={() => setKbOn(false)}
    >
      <defs>
        <clipPath id={`rhb-${clipId}`}>
          <polygon points={hexPoints(0, 0, HEX_R - 1)} />
        </clipPath>
      </defs>
      {cells.map((cell) => {
        const { q, r, x, y, dist } = cell;
        const isCenter = q === 0 && r === 0;
        const glyph = glyphFor(q, r);
        const pressed = !!glyph.text;
        return (
          <g
            key={keyOf(q, r)}
            className={`rhb-cell${isCenter ? ' is-center' : ''}${glyph.className ? ` ${glyph.className}` : ''}`}
            data-q={q}
            data-r={r}
            role="button"
            aria-pressed={pressed}
            aria-label={`相对坐标 dq ${q}, dr ${r}，距离 ${dist}${pressed ? '，已选中' : ''}`}
            onPointerDown={(event) => onPointerDown(event, q, r)}
            onPointerEnter={() => hoverCell(q, r)}
          >
            <title>{`dq ${q > 0 ? `+${q}` : q}, dr ${r > 0 ? `+${r}` : r} · 距离 ${dist}`}</title>
            <polygon
              className="rhb-fill"
              points={hexPoints(x, y, HEX_R - 1)}
              fill={isCenter ? centerFill : undefined}
            />
            {isCenter && centerTexture && (
              <image
                className="rhb-centerimg"
                href={centerTexture}
                x={-HEX_R * 0.96}
                y={-HEX_R * 1.08}
                width={HEX_R * 1.92}
                height={HEX_R * 2.16}
                preserveAspectRatio="xMidYMid slice"
                clipPath={`url(#rhb-${clipId})`}
                pointerEvents="none"
              />
            )}
            {isCenter && (
              <polygon
                className="rhb-centerring"
                points={hexPoints(x, y, HEX_R - 1)}
                pointerEvents="none"
              />
            )}
            <text className="rhb-glyph" x={x} y={y - (showCoords && pressed ? 5 : 0)}>
              {glyph.text}
            </text>
            <text className="rhb-coord" x={x} y={y + 8}>
              {q},{r}
            </text>
          </g>
        );
      })}
      {Array.from({ length: radius }, (_, index) => {
        const d = index + 1;
        const rad = ((3 * d + 2) / 2) * HEX_R;
        return <polygon key={d} className="rhb-ring" points={hexPoints(0, 0, rad)} />;
      })}
      <polygon
        className={`rhb-kb${kbOn ? ' on' : ''}`}
        points={hexPoints(kbPoint.x, kbPoint.y, HEX_R - 1)}
        pointerEvents="none"
      />
    </svg>
  );
}
