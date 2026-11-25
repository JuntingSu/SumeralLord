// 右栏「势力」页签：卡片式座次、旗帜、队伍、AI；拖拽换座。
import { useEffect, useRef, useState } from 'react';
import type { MapFileData, MapPlayer } from '@dl/shared';
import {
  AI_LABELS,
  AI_LEVELS,
  FLAG_IMAGE_NUMS,
  flagColor,
  flagImageOwner,
} from '../../core/constants';
import { useEditorStore } from '../../store/editorStore';
import { Icon } from '../../trigger/macro-editor/Icon';
import { useOutside } from '../ui';
import type { ConfirmRequest } from '../Inspector';

const FLAG_OPTIONS = [0, ...FLAG_IMAGE_NUMS];

function FlagSwatch({ flag, size = 20 }: { flag: number; size?: number }) {
  const url = flagImageOwner(flag);
  return (
    <span
      className="nle-flag-swatch"
      style={
        url
          ? { backgroundImage: `url('${url}')`, width: size, height: size }
          : { backgroundColor: flagColor(flag), width: size, height: size }
      }
    />
  );
}

function PlayerCard({
  player,
  map,
  confirm,
  setStatus,
  onDragStart,
  onDropOn,
}: {
  player: MapPlayer;
  map: MapFileData;
  confirm: (request: ConfirmRequest) => void;
  setStatus: (text: string, kind?: 'ok' | 'error') => void;
  onDragStart: (seat: number) => void;
  onDropOn: (seat: number) => void;
}) {
  const commit = useEditorStore((state) => state.commit);
  const removePlayer = useEditorStore((state) => state.removePlayer);
  const [name, setName] = useState(player.name);
  const [team, setTeam] = useState(player.team);
  const [flagOpen, setFlagOpen] = useState(false);
  const [over, setOver] = useState(false);
  const flagRef = useOutside<HTMLDivElement>(() => setFlagOpen(false), flagOpen);
  const dragRef = useRef(false);

  useEffect(() => setName(player.name), [player.name]);
  useEffect(() => setTeam(player.team), [player.team]);

  const triggers = map.triggers?.length ?? 0;
  const remove = (): void => {
    const run = (): void => {
      removePlayer(player.seat);
      setStatus(`已删除势力 P${player.seat}`);
    };
    if (triggers > 0) {
      confirm({
        title: '删除势力',
        body: `该地图包含 ${triggers} 个触发器。删除势力会清理该座次的地块并重编号后续座次，触发器里的势力引用可能失效。`,
        confirmLabel: '删除势力',
        danger: true,
        onConfirm: run,
      });
      return;
    }
    run();
  };

  return (
    <div
      className={`nle-player${over ? ' is-over' : ''}`}
      draggable
      onDragStart={(event) => {
        const target = event.target as HTMLElement;
        if (target.closest('input, select, textarea, button')) {
          event.preventDefault();
          return;
        }
        dragRef.current = true;
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/x-nle-seat', String(player.seat));
        onDragStart(player.seat);
      }}
      onDragEnd={() => {
        dragRef.current = false;
      }}
      onDragOver={(event) => {
        if (!dragRef.current) return;
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(event) => {
        event.preventDefault();
        setOver(false);
        onDropOn(player.seat);
      }}
    >
      <div className="nle-player-top">
        <span className="nle-grip" title="按住拖动调整座次">
          <Icon name="grip" size={13} />
        </span>
        <span className="nle-seat mono">{player.seat}</span>
        <div className="nle-flag-wrap" ref={flagRef}>
          <button
            type="button"
            className="nle-flag-btn"
            title="选择旗帜"
            onClick={() => setFlagOpen((open) => !open)}
          >
            <FlagSwatch flag={player.flag} />
            <span className="mono">旗 {player.flag}</span>
            <Icon name="chev" size={11} />
          </button>
          {flagOpen ? (
            <div className="nle-pop nle-flag-pop">
              <div className="nle-pop-head">
                <span>选择旗帜</span>
                <span className="mono">31 面</span>
              </div>
              <div className="nle-flag-grid">
                {FLAG_OPTIONS.map((flag) => (
                  <button
                    key={flag}
                    type="button"
                    className={`nle-flag-opt${flag === player.flag ? ' on' : ''}`}
                    onClick={() => {
                      setFlagOpen(false);
                      commit(() => {
                        player.flag = flag;
                      });
                    }}
                  >
                    <FlagSwatch flag={flag} size={24} />
                    <span className="mono">{flag}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </div>
        <input
          className="inp nle-player-name"
          value={name}
          placeholder="势力名称"
          onChange={(event) => setName(event.target.value)}
          onBlur={() => {
            const value = name.trim() || player.name;
            setName(value);
            if (value !== player.name) {
              commit(() => {
                player.name = value;
              });
            }
          }}
        />
        <button type="button" className="icon-btn nle-danger-hover" title="删除势力" aria-label="删除势力" onClick={remove}>
          <Icon name="trash" size={14} />
        </button>
      </div>
      <div className="nle-player-bottom">
        <label className="nle-mini-field">
          <span>队伍</span>
          <input
            className="inp mono"
            type="number"
            min={1}
            max={32}
            value={team}
            onChange={(event) => setTeam(Number(event.target.value))}
            onBlur={() => {
              const value = Math.max(1, Math.min(32, Math.round(team || 1)));
              setTeam(value);
              if (value !== player.team) {
                commit(() => {
                  player.team = value;
                });
              }
            }}
          />
        </label>
        <label className="nle-mini-field nle-mini-field-grow">
          <span>电脑</span>
          <select
            className="sel"
            value={player.computer}
            onChange={(event) => {
              const value = Number(event.target.value);
              commit(() => {
                player.computer = value;
              });
            }}
          >
            {AI_LEVELS.map((level) => (
              <option key={level} value={level}>
                {AI_LABELS[level]}
              </option>
            ))}
          </select>
        </label>
      </div>
    </div>
  );
}

export function PlayersTab({
  map,
  confirm,
  setStatus,
}: {
  map: MapFileData | null;
  confirm: (request: ConfirmRequest) => void;
  setStatus: (text: string, kind?: 'ok' | 'error') => void;
}) {
  const addPlayer = useEditorStore((state) => state.addPlayer);
  const pushUndo = useEditorStore((state) => state.pushUndo);
  const moveSeat = useEditorStore((state) => state.moveSeat);
  const dragSeat = useRef<number | null>(null);
  if (!map) return null;
  const list = [...map.player_list].sort((a, b) => a.seat - b.seat);
  const triggers = map.triggers?.length ?? 0;

  const add = (): void => {
    const run = (): void => {
      addPlayer();
      setStatus('已新增势力');
    };
    if (triggers > 0) {
      confirm({
        title: '新增势力',
        body: `该地图包含 ${triggers} 个触发器。新增势力会改变势力数量，触发器里的座次引用可能失效。`,
        confirmLabel: '新增势力',
        onConfirm: run,
      });
      return;
    }
    run();
  };

  return (
    <div className="nle-tab-page">
      <div className="nle-tab-intro">
        <span>拖动卡片或用右侧手柄调整座次；座次变化会同步改写棋盘归属。</span>
      </div>
      <div className="nle-player-list">
        {list.map((player) => (
          <PlayerCard
            key={player.seat}
            player={player}
            map={map}
            confirm={confirm}
            setStatus={setStatus}
            onDragStart={(seat) => {
              dragSeat.current = seat;
            }}
            onDropOn={(target) => {
              const from = dragSeat.current;
              dragSeat.current = null;
              if (from === null || from === target) return;
              pushUndo();
              moveSeat(from, target);
              setStatus(`已把 P${from} 调整到座次 ${target}`);
            }}
          />
        ))}
      </div>
      <button type="button" className="btn nle-wide-btn" onClick={add}>
        <Icon name="plus" size={13} />新增势力
      </button>
      <p className="field-hint">势力颜色由旗帜编号决定；座位颜色仅用于界面辅助。</p>
    </div>
  );
}
