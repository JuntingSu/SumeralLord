// 新建地图：空白 / 随机 / 对称 三个入口共用一套参数。
import { useState } from 'react';
import { SYM_COLUMN_RANGE, SYM_ROW_RANGE, generateSymMap } from '@dl/shared';
import { defaultAuthor, randomId, createDefaultMap } from '../core/map';
import { generate, type GeneratorMode } from '../core/generator';
import { useEditorStore } from '../store/editorStore';
import { Icon } from '../trigger/macro-editor/Icon';
import { Modal, Tabs } from './ui';

type Tab = 'blank' | 'random' | 'sym';

const MODE_OPTIONS: Array<{ value: GeneratorMode; label: string; desc: string }> = [
  { value: 'plain', label: '均衡', desc: '陆地为主，少量水域与山地' },
  { value: 'random', label: '破碎', desc: '五种地形均匀随机' },
  { value: 'river', label: '河谷', desc: '大片水域与沿岸平原' },
  { value: 'pvp', label: '对局', desc: '对称感更强的多人地形' },
];

function normalizeSymSize(value: number, min: number, max: number): number {
  let n = Math.round(value || min);
  n = Math.max(min, Math.min(max, n));
  if (n % 2 === 0) n = n + 1 <= max ? n + 1 : n - 1;
  return n;
}

export function NewMapDialog({
  username,
  onClose,
  onCreated,
}: {
  username?: string | null;
  onClose: () => void;
  onCreated: (text: string) => void;
}) {
  const [tab, setTab] = useState<Tab>('blank');
  const [row, setRow] = useState(9);
  const [column, setColumn] = useState(11);
  const [players, setPlayers] = useState(2);
  const [mode, setMode] = useState<GeneratorMode>('plain');
  const [symmetry, setSymmetry] = useState<'axis' | 'center'>('axis');
  const [error, setError] = useState('');

  const create = (): void => {
    setError('');
    try {
      if (tab === 'blank') {
        const nextRow = Math.max(2, Math.min(64, Math.round(row || 9)));
        const nextColumn = Math.max(2, Math.min(64, Math.round(column || 11)));
        const nextPlayers = Math.max(1, Math.min(8, Math.round(players || 2)));
        const map = createDefaultMap(nextRow, nextColumn, nextPlayers);
        map.author = defaultAuthor(username);
        useEditorStore.getState().unlinkWork();
        useEditorStore.getState().setMap(map, randomId());
        onCreated(`已新建 ${nextRow}×${nextColumn}、${nextPlayers} 势力地图`);
        onClose();
        return;
      }
      if (tab === 'random') {
        const opts = {
          row: Math.max(3, Math.min(30, Math.round(row || 9))),
          column: Math.max(3, Math.min(40, Math.round(column || 11))),
          playerNum: Math.max(1, Math.min(8, Math.round(players || 2))),
          mode,
        };
        const map = generate(opts);
        map.author = defaultAuthor(username);
        useEditorStore.getState().unlinkWork();
        useEditorStore.getState().setMap(map, randomId());
        onCreated(`已生成随机地图（${opts.row}×${opts.column}，${opts.playerNum} 势力）`);
        onClose();
        return;
      }
      const nextRow = normalizeSymSize(row, SYM_ROW_RANGE.min, SYM_ROW_RANGE.max);
      const nextColumn = normalizeSymSize(column, SYM_COLUMN_RANGE.min, SYM_COLUMN_RANGE.max);
      const result = generateSymMap({ row: nextRow, column: nextColumn, symmetry, id: randomId() });
      result.map.author = defaultAuthor(username);
      useEditorStore.getState().unlinkWork();
      useEditorStore.getState().setMap(result.map, result.id);
      onCreated(
        `已生成${symmetry === 'axis' ? '轴对称' : '中心对称'} 1v1 地图（${nextRow}×${nextColumn}，出生点距离 ${result.spawnDistance}）`,
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <Modal
      title="新建地图"
      subtitle="空白地图适合手工铺图；随机与对称会直接生成一张可玩底图。"
      onClose={onClose}
      size="md"
      footer={
        <>
          <button type="button" className="btn ghost" onClick={onClose}>
            取消
          </button>
          <button type="button" className="btn primary" onClick={create}>
            <Icon name="plus" size={13} />创建地图
          </button>
        </>
      }
    >
      <Tabs
        value={tab}
        onChange={(next) => {
          setTab(next);
          setError('');
          if (next === 'sym') {
            setRow(9);
            setColumn(11);
            setPlayers(2);
          } else {
            setRow(9);
            setColumn(11);
            setPlayers(2);
          }
        }}
        items={[
          { value: 'blank', label: '空白' },
          { value: 'random', label: '随机' },
          { value: 'sym', label: '对称 1v1' },
        ]}
      />

      <div className="nle-form-grid">
        <label className="field">
          <span className="field-label">{tab === 'sym' ? '行（奇数）' : '行数'}</span>
          <input
            className="inp mono"
            type="number"
            min={tab === 'sym' ? SYM_ROW_RANGE.min : tab === 'random' ? 3 : 2}
            max={tab === 'sym' ? SYM_ROW_RANGE.max : tab === 'random' ? 30 : 64}
            value={row}
            onChange={(event) => setRow(Number(event.target.value))}
          />
        </label>
        <label className="field">
          <span className="field-label">{tab === 'sym' ? '列（奇数）' : '列数'}</span>
          <input
            className="inp mono"
            type="number"
            min={tab === 'sym' ? SYM_COLUMN_RANGE.min : tab === 'random' ? 3 : 2}
            max={tab === 'sym' ? SYM_COLUMN_RANGE.max : tab === 'random' ? 40 : 64}
            value={column}
            onChange={(event) => setColumn(Number(event.target.value))}
          />
        </label>
        <label className="field">
          <span className="field-label">势力数</span>
          <input
            className="inp mono"
            type="number"
            min={1}
            max={8}
            value={tab === 'sym' ? 2 : players}
            disabled={tab === 'sym'}
            onChange={(event) => setPlayers(Number(event.target.value))}
          />
        </label>
      </div>

      {tab === 'random' ? (
        <div className="nle-option-grid">
          {MODE_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              className={`nle-option${mode === option.value ? ' on' : ''}`}
              onClick={() => setMode(option.value)}
            >
              <b>{option.label}</b>
              <span>{option.desc}</span>
            </button>
          ))}
        </div>
      ) : null}

      {tab === 'sym' ? (
        <div className="nle-option-grid nle-option-grid-2">
          {([
            ['axis', '轴对称', '左右镜像，适合 1v1 公平对局'],
            ['center', '中心对称', '旋转 180°，出生点对角分布'],
          ] as const).map(([value, label, desc]) => (
            <button
              key={value}
              type="button"
              className={`nle-option${symmetry === value ? ' on' : ''}`}
              onClick={() => setSymmetry(value)}
            >
              <b>{label}</b>
              <span>{desc}</span>
            </button>
          ))}
        </div>
      ) : null}

      <p className="field-hint">
        {tab === 'blank'
          ? '默认全平原、无主、无驻军；创建后可用画笔铺设地形与势力。'
          : tab === 'random'
            ? '随机地图会生成地形与初始据点；出生点与势力需要在大图上手工微调。'
            : '对称生成固定 2 势力，行列按奇数取整；出生点距离由算法保证。'}
      </p>
      {error ? <p className="nle-form-error">{error}</p> : null}
    </Modal>
  );
}
