// 新建宏：先选条件/效果/值；效果再选单根/片段；创建后类型锁定。
import { useEffect, useRef, useState } from 'react';
import type { ComponentFamily, MacroKind } from '@dl/shared';
import { Icon } from '../../../components/Icon';
import { famName } from './model/labels';

export interface NewMacroResult {
  family: ComponentFamily;
  kind: MacroKind;
  name: string;
}

const FAMILIES: Array<{ family: ComponentFamily; sub: string }> = [
  { family: 'effect', sub: '做一件事；可单根或片段' },
  { family: 'condition', sub: '判断一件事；固定单根' },
  { family: 'value', sub: '产生一个值；固定单根' },
];

export function NewMacroDialog({
  open,
  onClose,
  onCreate,
}: {
  open: boolean;
  onClose: () => void;
  onCreate: (result: NewMacroResult) => void;
}) {
  const ref = useRef<HTMLDialogElement | null>(null);
  const [family, setFamily] = useState<ComponentFamily>('effect');
  const [kind, setKind] = useState<MacroKind>('component');
  const [combo, setCombo] = useState(false);
  const [name, setName] = useState('新触发器宏');

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  useEffect(() => {
    if (family !== 'effect') setKind('component');
  }, [family]);

  const submit = (): void => {
    if (combo) {
      onCreate({ family: 'effect', kind: 'trigger', name: name.trim() || '触发器组合' });
      return;
    }
    onCreate({ family, kind: family === 'effect' ? kind : 'component', name: name.trim() || '新触发器宏' });
  };

  return (
    <dialog
      ref={ref}
      className="mxe-dialog"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      aria-labelledby="newMacroTitle"
    >
      <div className="mxe-app" style={{ display: 'contents' }}>
      <div className="dlg-head">
        <Icon name="info" size={16} />
        <div className="dlg-title" id="newMacroTitle">新建触发器宏</div>
      </div>
      <div className="dlg-body">
        <div className="dlg-field">
          <span>宏类型</span>
          <div className="dlg-choice">
            {FAMILIES.map((entry) => (
              <button
                key={entry.family}
                type="button"
                className={!combo && entry.family === family ? 'on' : ''}
                onClick={() => {
                  setCombo(false);
                  setFamily(entry.family);
                }}
              >
                <span className="ch-t">{famName(entry.family)}宏</span>
                <span className="ch-s">{entry.sub}</span>
              </button>
            ))}
            <button type="button" className={combo ? 'on' : ''} onClick={() => setCombo(true)}>
              <span className="ch-t">触发器组合</span>
              <span className="ch-s">把多个完整触发器打包，暴露参数洞与条件/效果插槽</span>
            </button>
          </div>
        </div>
        {!combo && family === 'effect' && (
          <div className="dlg-field">
            <span>形态</span>
            <div className="dlg-choice" style={{ gridTemplateColumns: '1fr 1fr' }}>
              <button type="button" className={kind === 'component' ? 'on' : ''} onClick={() => setKind('component')}>
                <span className="ch-t">单根</span>
                <span className="ch-s">作为一个组件使用</span>
              </button>
              <button type="button" className={kind === 'fragment' ? 'on' : ''} onClick={() => setKind('fragment')}>
                <span className="ch-t">片段</span>
                <span className="ch-s">按顺序展开多个效果</span>
              </button>
            </div>
          </div>
        )}
        <div className="dlg-field">
          <span>名称</span>
          <input
            className="tge-input"
            value={name}
            maxLength={32}
            autoComplete="off"
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') submit();
            }}
          />
        </div>
        <div className="dlg-note">
          类型创建后不能更改。条件/值宏固定单根；效果宏可以选择片段。之后可以在左栏修改名称与说明。
        </div>
      </div>
      <div className="dlg-foot">
        <span className="spacer" />
        <button type="button" className="btn ghost" onClick={onClose}>取消</button>
        <button type="button" className="btn primary" onClick={submit}>创建</button>
      </div>
      </div>
    </dialog>
  );
}
