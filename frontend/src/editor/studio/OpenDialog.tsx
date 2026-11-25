// 打开地图：我的作品 / 服务器 / 本地 JSON / 地图码。
import { useEffect, useRef, useState } from 'react';
import type { MapMeta, UserMapMeta } from '@dl/shared';
import { listMyMaps } from '../../api/userMaps';
import { searchMaps } from '../core/io';
import { Icon } from '../trigger/macro-editor/Icon';
import { Modal, Tabs, EmptyState, formatTime } from './ui';

type Tab = 'work' | 'server' | 'local' | 'code';

const PAGE_SIZE = 12;

export function OpenDialog({
  onClose,
  onPickWork,
  onPickServer,
  onOpenFile,
  onImportCode,
}: {
  onClose: () => void;
  onPickWork: (id: string) => Promise<boolean>;
  onPickServer: (id: string) => Promise<boolean>;
  onOpenFile: (file: File) => Promise<boolean>;
  onImportCode: (code: string) => Promise<boolean>;
}) {
  const [tab, setTab] = useState<Tab>('work');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');

  // 我的作品
  const [works, setWorks] = useState<UserMapMeta[] | null>(null);
  const [workTotal, setWorkTotal] = useState(0);
  const [workPage, setWorkPage] = useState(1);
  const [workQuery, setWorkQuery] = useState('');

  // 服务器
  const [servers, setServers] = useState<MapMeta[] | null>(null);
  const [serverQuery, setServerQuery] = useState('');

  // 地图码
  const [code, setCode] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (tab !== 'work') return;
    let alive = true;
    setWorks((current) => current ?? null);
    const timer = window.setTimeout(() => {
      listMyMaps({ search: workQuery.trim() || undefined, page: workPage, pageSize: PAGE_SIZE, sort: 'recent' })
        .then((result) => {
          if (!alive) return;
          setWorks(result.mapList);
          setWorkTotal(result.total);
        })
        .catch((err: unknown) => {
          if (!alive) return;
          setWorks([]);
          setError(err instanceof Error ? err.message : '我的作品加载失败');
        });
    }, 180);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [tab, workPage, workQuery]);

  useEffect(() => {
    if (tab !== 'server') return;
    let alive = true;
    const timer = window.setTimeout(() => {
      searchMaps(serverQuery)
        .then((list) => {
          if (alive) setServers(list);
        })
        .catch((err: unknown) => {
          if (!alive) return;
          setServers([]);
          setError(err instanceof Error ? err.message : '服务器地图加载失败');
        });
    }, 180);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [tab, serverQuery]);

  const workPages = Math.max(1, Math.ceil(workTotal / PAGE_SIZE));

  const pick = async (key: string, action: () => Promise<boolean>): Promise<void> => {
    setBusy(key);
    setError('');
    try {
      const ok = await action();
      if (ok) onClose();
    } finally {
      setBusy(null);
    }
  };

  const importFile = async (file: File | undefined): Promise<void> => {
    if (!file) return;
    await pick('file', () => onOpenFile(file));
  };

  return (
    <Modal
      title="打开地图"
      subtitle="从我的作品、官方服务器、本地 JSON 或旧版地图码继续编辑。"
      onClose={onClose}
      size="lg"
    >
      <Tabs
        value={tab}
        onChange={(next) => {
          setTab(next);
          setError('');
        }}
        items={[
          { value: 'work', label: '我的作品' },
          { value: 'server', label: '服务器地图' },
          { value: 'local', label: '本地 JSON' },
          { value: 'code', label: '地图码' },
        ]}
      />

      {error ? <p className="nle-form-error">{error}</p> : null}

      {tab === 'work' ? (
        <div className="nle-open-pane">
          <div className="nle-search">
            <Icon name="search" size={13} />
            <input
              className="inp"
              placeholder="搜索标题 / 作者 / 标签"
              value={workQuery}
              onChange={(event) => {
                setWorkQuery(event.target.value);
                setWorkPage(1);
              }}
            />
          </div>
          {works === null ? (
            <p className="nle-loading">加载中…</p>
          ) : works.length === 0 ? (
            <EmptyState
              icon={<Icon name="file" size={20} />}
              title={workQuery ? '没有匹配的作品' : '还没有保存过作品'}
              text={workQuery ? '换个关键词试试。' : '在地图编辑器里点「保存作品」即可创建。'}
            />
          ) : (
            <div className="nle-pick-list">
              {works.map((work) => {
                const key = `w:${work.id}`;
                return (
                  <button
                    key={work.id}
                    type="button"
                    className="nle-pick-row"
                    disabled={busy !== null}
                    onClick={() => void pick(key, () => onPickWork(work.id))}
                  >
                    <span className="nle-pick-main">
                      <b>{work.title || '未命名地图'}</b>
                      <span>
                        {work.author || '未署名'} · {work.playerNum} 势力 · {work.row}×{work.column}
                      </span>
                    </span>
                    <span className="nle-pick-meta mono">{formatTime(work.updatedAt)}</span>
                    {work.published ? <span className="nle-badge is-pub">已发布</span> : null}
                    <span className="nle-pick-go">
                      {busy === key ? '…' : <Icon name="chev" size={13} />}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
          {works && works.length > 0 ? (
            <div className="nle-page-bar">
              <span className="mono">共 {workTotal} 张</span>
              <span className="spacer" />
              <button type="button" className="btn sm" disabled={workPage <= 1} onClick={() => setWorkPage((page) => page - 1)}>
                上一页
              </button>
              <span className="mono nle-page-num">
                {workPage} / {workPages}
              </span>
              <button
                type="button"
                className="btn sm"
                disabled={workPage >= workPages}
                onClick={() => setWorkPage((page) => page + 1)}
              >
                下一页
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {tab === 'server' ? (
        <div className="nle-open-pane">
          <div className="nle-search">
            <Icon name="search" size={13} />
            <input
              className="inp"
              placeholder="搜索官方地图（标题 / 作者 / 简介 / 标签）"
              value={serverQuery}
              onChange={(event) => setServerQuery(event.target.value)}
            />
          </div>
          {servers === null ? (
            <p className="nle-loading">加载中…</p>
          ) : servers.length === 0 ? (
            <EmptyState
              icon={<Icon name="search" size={20} />}
              title="没有匹配的服务器地图"
              text="换个关键词，或检查后端服务是否可用。"
            />
          ) : (
            <div className="nle-pick-list">
              {servers.map((item) => {
                const key = `s:${item.id}`;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className="nle-pick-row"
                    disabled={busy !== null}
                    onClick={() => void pick(key, () => onPickServer(item.id))}
                  >
                    <span className="nle-pick-main">
                      <b>{item.title}</b>
                      <span>
                        {item.author || '官方'} · {item.playerNum} 人 · {item.row}×{item.column}
                      </span>
                    </span>
                    <span className="nle-pick-tags">
                      {(item.tags ?? []).slice(0, 2).map((tag) => (
                        <span className="tag" key={tag}>
                          {tag}
                        </span>
                      ))}
                    </span>
                    <span className="nle-pick-go">
                      {busy === key ? '…' : <Icon name="chev" size={13} />}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      ) : null}

      {tab === 'local' ? (
        <div className="nle-open-pane">
          <div
            className="nle-drop"
            role="button"
            tabIndex={0}
            onClick={() => fileRef.current?.click()}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') fileRef.current?.click();
            }}
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
              event.preventDefault();
              void importFile(event.dataTransfer.files?.[0]);
            }}
          >
            <Icon name="upload" size={24} />
            <b>选择或拖入地图 JSON</b>
            <span>接受 .json；读取后直接替换当前编辑内容。</span>
            <input
              ref={fileRef}
              type="file"
              accept=".json,application/json"
              hidden
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                void importFile(file);
              }}
            />
          </div>
          {busy === 'file' ? <p className="nle-loading">正在读取文件…</p> : null}
        </div>
      ) : null}

      {tab === 'code' ? (
        <div className="nle-open-pane">
          <label className="field">
            <span className="field-label">旧版地图码（base64）</span>
            <textarea
              className="ta mono"
              rows={6}
              value={code}
              spellCheck={false}
              placeholder="粘贴地图码…"
              onChange={(event) => setCode(event.target.value)}
            />
            <span className="field-hint">
              会自动删除星星模式、映射地形码、把玩家旗帜重编号为 1..30。
            </span>
          </label>
          {busy === 'code' ? <p className="nle-loading">正在解析地图码…</p> : null}
          <button
            type="button"
            className="btn primary"
            disabled={busy !== null || !code.trim()}
            onClick={() => void pick('code', () => onImportCode(code))}
          >
            <Icon name="download" size={13} />导入地图码
          </button>
        </div>
      ) : null}
    </Modal>
  );
}
