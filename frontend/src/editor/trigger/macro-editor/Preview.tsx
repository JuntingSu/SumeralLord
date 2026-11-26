// 调用预览：用样例句渲染一段或多段展示模板，参数可直接输入；插槽显示调用方占位。
// 组件宏传入单段，触发器组合传入 when + then 两段（同时显示）。
import { useEffect, useState } from 'react';
import type { ComponentFamily, DisplaySegment, TypeId } from '@dl/shared';
import { getTypeDef } from '@dl/shared';
import { Icon } from './Icon';
import { famName } from './model/labels';
import type { SymbolSelect } from './SentenceCard';
import type { HoleInfo, SlotInfo } from './model/holes';

type Mode = 'typical' | 'empty' | 'extreme';

function kindOf(type: TypeId | undefined): 'number' | 'bool' | 'enum' | 'text' {
  if (!type) return 'text';
  const def = getTypeDef(type);
  if (!def) return 'text';
  if (def.shape === 'enum' || def.widget === 'select') return 'enum';
  if (def.runtimeType === 'boolean') return 'bool';
  if (def.runtimeType === 'number') return 'number';
  return 'text';
}

function sampleFor(hole: HoleInfo, mode: Mode): string {
  const type = hole.type;
  const kind = kindOf(type);
  if (mode === 'empty') return kind === 'bool' ? 'false' : '';
  if (mode === 'extreme') {
    if (kind === 'number') return '999';
    return '—';
  }
  if (kind === 'number') {
    if (type === 'seat') return '1';
    if (type === 'tile') return '0';
    if (type === 'relativeTile') return 'Δ0, 0';
    return '3';
  }
  if (kind === 'bool') return 'true';
  if (kind === 'enum') {
    const option = getTypeDef(type ?? '')?.values?.[0];
    return option ? String(option.value) : '';
  }
  if (type === 'text' || type === 'textId') return '示例文本';
  if (type === 'triggerId') return 'trigger';
  if (type === 'varId') return 'var';
  return '示例';
}

export interface PreviewSource {
  label: string;
  version: number;
  family: ComponentFamily | 'trigger';
  /** 依次显示的展示段落（触发器组合的 when + then） */
  blocks: Array<{ key: string; segments: DisplaySegment[] }>;
  holes: HoleInfo[];
  slots: SlotInfo[];
}

export function Preview({
  source,
  onSelectSymbol,
}: {
  source: PreviewSource;
  onSelectSymbol: (symbol: SymbolSelect) => void;
}) {
  const [mode, setMode] = useState<Mode>('typical');
  const [samples, setSamples] = useState<Record<string, string>>({});
  const holes = source.holes;

  useEffect(() => {
    setSamples((current) => {
      const next = { ...current };
      for (const hole of holes) {
        if (next[hole.name] === undefined) next[hole.name] = sampleFor(hole, mode);
      }
      return next;
    });
  }, [holes, mode]);

  const applyMode = (next: Mode): void => {
    setMode(next);
    const map: Record<string, string> = {};
    for (const hole of holes) map[hole.name] = sampleFor(hole, next);
    setSamples(map);
  };

  const blocks = source.blocks.filter(
    (block) => block.segments.some((segment) => segment.kind !== 'text' || segment.text.trim()),
  );
  const preset = [
    { key: 'typical' as const, label: '典型' },
    { key: 'empty' as const, label: '空值' },
    { key: 'extreme' as const, label: '极值' },
  ];

  const renderSegment = (segment: DisplaySegment, key: string): React.ReactNode => {
    switch (segment.kind) {
      case 'text':
        return <span key={key}>{segment.text}</span>;
      case 'group':
        return <span key={key}>{segment.segments.map((inner, i) => renderSegment(inner, `${key}.${i}`))}</span>;
      case 'param': {
        const hole = holes.find((entry) => entry.name === segment.key);
        if (!hole) {
          return (
            <span className="pv-missing" key={key}>
              <Icon name="warn" size={10} />
              {segment.key}
            </span>
          );
        }
        return (
          <span key={key}>
            <span className="pv-annot">{hole.name}</span>
            <SampleControl
              hole={hole}
              value={samples[hole.name] ?? ''}
              onChange={(value) => setSamples((current) => ({ ...current, [hole.name]: value }))}
            />
          </span>
        );
      }
      case 'slot': {
        const info = source.slots.find((entry) => entry.slot.name === segment.name);
        const cond = info?.slot.slotKind === 'condition';
        return (
          <button
            key={key}
            type="button"
            className={`pv-slot${cond ? ' cond' : ''}`}
            title="调用方会在这里提供组件"
            onClick={() => onSelectSymbol({ kind: 'slot', id: segment.name })}
          >
            <Icon name="slot" size={12} />
            {info?.annotation ?? segment.name}
          </button>
        );
      }
      case 'patch':
        return (
          <span className="pv-annot" key={key}>
            可选参数
          </span>
        );
      case 'list':
        return (
          <span className="pv-missing" key={key}>
            {segment.key} 列表
          </span>
        );
    }
  };

  return (
    <section className="preview-sec" data-component="Preview">
      <div className="preview-head">
        <span className="t">调用预览</span>
        <span className="sub">像正常组件一样交互</span>
        <div className="preview-tools">
          <div className="preset" role="group" aria-label="样例预置">
            {preset.map((entry) => (
              <button
                key={entry.key}
                type="button"
                className={mode === entry.key ? 'on' : ''}
                onClick={() => applyMode(entry.key)}
              >
                {entry.label}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="preview-body">
        <div className="preview-card" data-family={source.family}>
          <div className="preview-card-head">
            <span className="pc-glyph">
              <Icon name={source.family === 'trigger' ? 'spark' : source.family} size={14} />
            </span>
            <span className="pc-title">{source.label || '未命名宏'}</span>
            <span className="pc-ver">v{source.version}</span>
            <span className="spacer" />
            <span className="pc-owner">
              {source.family === 'trigger' ? '触发器组合' : `${famName(source.family)}宏`} · 调用方
            </span>
          </div>
          {blocks.length === 0 ? (
            <div className="preview-empty">
              展示文本为空。
              <br />
              先写一句给玩家看的话，再把参数和插槽插进去。
            </div>
          ) : (
            blocks.map((block) => (
              <div className="preview-sentence" key={block.key}>
                {block.segments.map((segment, index) => renderSegment(segment, `${block.key}.${index}`))}
              </div>
            ))
          )}
          <div className="preview-foot">
            <span className="spacer" />
            <span>示例值只用于预览，不会写入宏</span>
          </div>
        </div>
        <div className="preview-note">
          预览里的参数控件就是调用方看到的形态。正式触发器里，参数洞由调用方填入，插槽由调用方提供组件。
        </div>
      </div>
    </section>
  );
}

function SampleControl({
  hole,
  value,
  onChange,
}: {
  hole: HoleInfo;
  value: string;
  onChange: (next: string) => void;
}) {
  const kind = kindOf(hole.type);
  const def = hole.type ? getTypeDef(hole.type) : undefined;
  if (kind === 'bool') {
    return (
      <select className="pv-sel" value={value || 'false'} onChange={(event) => onChange(event.target.value)}>
        <option value="true">是</option>
        <option value="false">否</option>
      </select>
    );
  }
  if (kind === 'enum' && def?.values) {
    return (
      <select className="pv-sel" value={value} onChange={(event) => onChange(event.target.value)}>
        {def.values.map((option) => (
          <option key={String(option.value)} value={String(option.value)}>
            {option.label}
          </option>
        ))}
      </select>
    );
  }
  return (
    <input
      className={`pv-input${kind === 'number' ? ' num' : ' txt'}`}
      type={kind === 'number' ? 'number' : 'text'}
      value={value}
      aria-label={hole.name}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}
