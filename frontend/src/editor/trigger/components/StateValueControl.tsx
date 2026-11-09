// 状态值控件：按 gamestate 路径类型渲染，并把地形/归属/阶段等数字显示为名称。
import { useLayoutEffect } from 'react';
import StatePaths from '../../legacy/statepaths';
import { AI_LABELS, AI_LEVELS, OWNER_LABELS } from '../../core/constants';
import { terrainLabel, terrainOrder } from '../../core/terrain-display';
import { useEditorStore } from '../../store/editorStore';

const PHASES: Array<[string, string]> = [
  ['PREPARE', '准备'],
  ['ACTION', '行动'],
  ['ADD_POINT', '加点'],
  ['END', '结束'],
];

const PHASE_LABELS: Record<string, string> = Object.fromEntries(PHASES);

function rawOf(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return '';
  return String(value);
}

export function stateValueLabel(kind: string, value: unknown): string {
  const raw = rawOf(value);
  switch (kind) {
    case 'terrain':
      return terrainLabel(Number(raw), {});
    case 'bool':
      return raw === 'true' ? '是' : raw === 'false' ? '否' : raw;
    case 'textVisible':
      return raw === 'true' ? '展示' : raw === 'false' ? '隐藏' : raw;
    case 'phase':
      return PHASE_LABELS[raw] ?? raw;
    case 'difficulty':
      return AI_LABELS[Number(raw)] ?? raw;
    case 'seat':
      return raw === 'player' ? '玩家' : raw === 'null' ? '无' : `P${raw}`;
    case 'owner':
      if (raw === 'player') return '玩家';
      if (raw === 'null') return '无兵';
      return OWNER_LABELS[Number(raw)] ?? `P${raw}`;
    case 'intent':
      return StatePaths.INTENT_LABELS[raw] ?? raw;
    default:
      return raw;
  }
}

interface Props {
  kind: string;
  value: unknown;
  nullable?: boolean;
  onChange: (value: unknown) => void;
}

export function StateValueControl({ kind, value, nullable, onChange }: Props) {
  const map = useEditorStore((s) => s.map);
  const terrainMeta = useEditorStore((s) => s.terrainMeta);
  const seats = [...(map?.player_list || [])].sort((a, b) => a.seat - b.seat);
  const raw = rawOf(value);

  useLayoutEffect(() => {
    if (raw) return;
    if (kind === 'bool' || kind === 'textVisible') onChange(true);
    else if (kind === 'phase') onChange('ACTION');
    else if (kind === 'terrain') onChange(0);
    else if (kind === 'difficulty') onChange(1);
    else if (kind === 'seat') onChange(seats[0] ? seats[0].seat : 'player');
    else if (kind === 'owner') onChange(seats[0] ? seats[0].seat : 0);
    else if (kind === 'intent') onChange(StatePaths.INTENTS[0]);
  }, [kind, raw, seats, onChange]);

  if (kind === 'bool' || kind === 'textVisible') {
    return (
      <select className="tws-input" value={raw || 'true'} onChange={(e) => onChange(e.target.value === 'true')}>
        <option value="true">{kind === 'textVisible' ? '展示' : '是'}</option>
        <option value="false">{kind === 'textVisible' ? '隐藏' : '否'}</option>
        {nullable ? <option value="null">无</option> : null}
      </select>
    );
  }
  if (kind === 'phase') {
    return (
      <select className="tws-input" value={raw || 'ACTION'} onChange={(e) => onChange(e.target.value)}>
        {PHASES.map(([v, label]) => (
          <option key={v} value={v}>{label}</option>
        ))}
        {nullable ? <option value="null">无</option> : null}
      </select>
    );
  }
  if (kind === 'terrain') {
    const order = terrainOrder(map);
    return (
      <select className="tws-input" value={raw || '0'} onChange={(e) => onChange(Number(e.target.value))}>
        {order.map((v) => (
          <option key={v} value={v}>{terrainLabel(v, terrainMeta)}</option>
        ))}
      </select>
    );
  }
  if (kind === 'difficulty') {
    return (
      <select className="tws-input" value={raw || '1'} onChange={(e) => onChange(Number(e.target.value))}>
        {AI_LEVELS.map((v) => (
          <option key={v} value={v}>{AI_LABELS[v] || v}</option>
        ))}
      </select>
    );
  }
  if (kind === 'seat') {
    return (
      <select
        className="tws-input"
        value={raw || (seats[0] ? String(seats[0].seat) : '')}
        onChange={(e) => {
          const v = e.target.value;
          onChange(v === 'null' ? null : v === 'player' ? 'player' : Number(v));
        }}
      >
        {seats.map((p) => <option key={p.seat} value={p.seat}>P{p.seat}</option>)}
        <option value="player">玩家</option>
        {nullable ? <option value="null">无</option> : null}
      </select>
    );
  }
  if (kind === 'owner') {
    return (
      <select
        className="tws-input"
        value={raw}
        onChange={(e) => {
          const v = e.target.value;
          onChange(v === 'null' ? null : v === 'player' ? 'player' : Number(v));
        }}
      >
        {seats.map((p) => <option key={p.seat} value={p.seat}>P{p.seat}</option>)}
        <option value="player">玩家</option>
        <option value="0">野生</option>
        <option value="255">阻挡</option>
        <option value="null">无兵</option>
      </select>
    );
  }
  if (kind === 'intent') {
    return (
      <select className="tws-input" value={raw} onChange={(e) => onChange(e.target.value === 'null' ? null : e.target.value)}>
        {StatePaths.INTENTS.map((v) => <option key={v} value={v}>{StatePaths.INTENT_LABELS[v] || v}</option>)}
        {nullable ? <option value="null">无</option> : null}
      </select>
    );
  }
  if (kind === 'text') {
    return <input className="tws-input" value={raw === 'null' ? '' : raw} onChange={(e) => onChange(e.target.value)} />;
  }
  return (
    <input
      className="tws-input"
      type="number"
      value={raw === 'null' ? '' : raw}
      onChange={(e) => {
        const v = e.target.value;
        if (v === '') onChange(nullable ? null : 0);
        else onChange(Number(v));
      }}
    />
  );
}
