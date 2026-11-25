// 画布尺寸弹窗：按方向增减行列，步长可调。
import { useState } from 'react';
import type { MapFileData } from '@dl/shared';
import { Modal } from './ui';

type Dir = 'top' | 'bottom' | 'left' | 'right';

const ROWS: Array<{ key: Dir; label: string }> = [
  { key: 'top', label: '上边' },
  { key: 'bottom', label: '下边' },
  { key: 'left', label: '左边' },
  { key: 'right', label: '右边' },
];

export function SizeDialog({
  map,
  onResize,
  onClose,
}: {
  map: MapFileData | null;
  onResize: (dir: Dir, delta: number) => void;
  onClose: () => void;
}) {
  const [step, setStep] = useState(1);
  return (
    <Modal
      title="调整画布"
      subtitle="按方向增减行列；改变坐标会先确认触发器引用风险。"
      onClose={onClose}
      size="sm"
      footer={
        <button type="button" className="btn primary" onClick={onClose}>
          完成
        </button>
      }
    >
      <div className="nle-size-current">
        <span>当前尺寸</span>
        <b className="mono">
          {map?.row ?? 0} × {map?.column ?? 0}
        </b>
      </div>
      <div className="nle-size-step">
        <span>步长</span>
        {[1, 2, 5, 10].map((value) => (
          <button
            key={value}
            type="button"
            className={step === value ? 'on' : ''}
            onClick={() => setStep(value)}
          >
            {value}
          </button>
        ))}
      </div>
      <div className="nle-size-grid">
        {ROWS.map(({ key, label }) => (
          <div key={key} className="nle-size-row">
            <span>{label}</span>
            <div className="nle-size-btns">
              <button type="button" className="btn sm" onClick={() => onResize(key, -step)}>
                −{step}
              </button>
              <button type="button" className="btn sm" onClick={() => onResize(key, step)}>
                +{step}
              </button>
            </div>
          </div>
        ))}
      </div>
      <p className="field-hint">
        手工扩缩上限 64 × 64。扩展会在该方向追加无主平原；收缩会裁掉该方向最外侧的一行/列。
      </p>
    </Modal>
  );
}
