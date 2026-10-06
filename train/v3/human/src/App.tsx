// v3 人类标注工作台（train/v3/human）：数据只从 data/ 目录读写（vite dev 中间件提供 API）。
//
// 界面结构：
//   menu（功能菜单）—— 当前仅"加点示范"一个入口；
//   addpoint（加点示范）—— 从 data/addpoint/unlabeled 随机抽题 → reducer 演算进加点阶段 →
//   人类逐步点连兵 +1（可悔棋）→ 结束回合：操作序列按规范序（coordinate 升序）排序、
//   追加 SWITCH_PHASE 写入"加点方案"，连同"回合结束时局面"一起提交 → 题目移入 labeled → 自动下一题。
import { useEffect, useRef, useState } from 'react';
import type { GameState, PlayerIntent } from '@dl/shared';
import { applyIntent } from '@dl/shared';
import BoardCanvas from './components/BoardCanvas';

interface AddPointQuestion {
  id: string;
  kind: string;
  createdAt: string;
  sourceGameId: string;
  sourceFile: string;
  eventId: number;
  turn: number;
  seat: number;
  points: number;
  phase: 'ACTION' | 'ADD_POINT';
  position: GameState;
  endPosition: GameState | null;
  addpointPlan: PlayerIntent[];
}

interface AddpointStats {
  labeled: number;
  unlabeled: number;
}

type Mode = 'menu' | 'addpoint';

/** 先手（seat 1）= 红色、后手（seat 2）= 蓝色（与前端 SEAT_COLORS 一致） */
function seatName(seat: number): string {
  return seat === 1 ? '红色' : seat === 2 ? '蓝色' : `座次 ${seat}`;
}

export default function App() {
  const [mode, setMode] = useState<Mode>('menu');
  const [stats, setStats] = useState<AddpointStats>({ labeled: 0, unlabeled: 0 });
  const [question, setQuestion] = useState<AddPointQuestion | null>(null);
  /** 加点工作局面（进入加点阶段后的当前状态） */
  const [workState, setWorkState] = useState<GameState | null>(null);
  /** 进入加点阶段时的起点局面（endPosition 计算基准；reducer 不可变，引用安全） */
  const startStateRef = useRef<GameState | null>(null);
  /** 悔棋栈：每次操作应用前的状态 */
  const [history, setHistory] = useState<GameState[]>([]);
  const [intents, setIntents] = useState<PlayerIntent[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 进入加点示范界面时弹出的使用说明窗口（帮助按钮可再次打开） */
  const [showHelp, setShowHelp] = useState(false);

  const showToast = (msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 3000);
  };

  // 功能菜单挂载/返回时刷新统计（数据只经 data/ 目录的 API 读取）
  useEffect(() => {
    if (mode !== 'menu') return;
    let cancelled = false;
    fetch('/api/addpoint/count')
      .then((r) => r.json())
      .then((d) => {
        if (!cancelled && d.ok) setStats({ labeled: d.labeled, unlabeled: d.unlabeled });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [mode]);

  /** 抽取下一题并初始化加点工作局面（题目局面为 ACTION 末 → 演算进 ADD_POINT） */
  const loadQuestion = async () => {
    setLoading(true);
    setError('');
    setQuestion(null);
    setWorkState(null);
    setHistory([]);
    setIntents([]);
    setSelected(null);
    startStateRef.current = null;
    try {
      const res = await fetch('/api/addpoint/pick');
      const data = (await res.json()) as { ok: boolean; question: AddPointQuestion | null; labeled: number; unlabeled: number; error?: string };
      if (!data.ok) throw new Error(data.error ?? '抽题失败');
      setStats({ labeled: data.labeled, unlabeled: data.unlabeled });
      if (!data.question) {
        setToast('暂无未标注题目');
        return;
      }
      const q = data.question;
      let base: GameState = q.position;
      if (base.phase === 'ACTION') {
        // 行动阶段结束的局面 → reducer 演算进加点阶段
        const r = applyIntent(base, { actor: { kind: 'PLAYER', seat: q.seat }, intent: { intentType: 'SWITCH_PHASE' } });
        if (!r.ok || r.state.phase !== 'ADD_POINT' || r.state.currentSeat !== q.seat) {
          setError(`题目 ${q.id} 无法演算进加点阶段（${r.ok ? `phase=${r.state.phase}` : r.reason}），请退出后重试`);
          return;
        }
        base = r.state;
      }
      if (base.phase !== 'ADD_POINT' || base.currentSeat !== q.seat) {
        setError(`题目 ${q.id} 局面不在加点阶段（phase=${base.phase}），请退出后重试`);
        return;
      }
      setQuestion(q);
      setWorkState(base);
      startStateRef.current = base;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  /** 本地验证并应用一条加点意图（ok → 应用前状态入栈 + 记录；拒绝 → 提示） */
  const applyAddIntent = (intent: PlayerIntent): boolean => {
    const q = question;
    const cur = workState;
    if (!q || !cur) return false;
    if (cur.currentSeat !== q.seat || cur.phase !== 'ADD_POINT') return false;
    const r = applyIntent(cur, { actor: { kind: 'PLAYER', seat: q.seat }, intent });
    if (!r.ok) {
      setError(`操作被拒绝：${r.reason}`);
      return false;
    }
    setError('');
    setHistory((h) => [...h, cur]);
    setIntents((i) => [...i, intent]);
    setWorkState(r.state);
    return true;
  };

  /** 棋盘交互：加点阶段点己方连兵 +1（点数用尽 reducer 自动结束回合） */
  const handleTileClick = (tile: number) => {
    const q = question;
    const cur = workState;
    if (!q || !cur) return;
    if (cur.currentSeat !== q.seat) {
      setError('回合已自动结束（点数用尽），可保存或悔棋');
      return;
    }
    if (cur.phase !== 'ADD_POINT') return;
    const soldier = cur.tiles[tile].soldier;
    if (!soldier || soldier.owner !== q.seat || !soldier.isLinked) {
      setError(soldier && soldier.owner === q.seat ? '该兵不是连兵，无法加点' : '只能点击己方连兵加点');
      return;
    }
    if (applyAddIntent({ intentType: 'ADD_POINT', coordinate: tile, amount: 1 })) setSelected(null);
  };

  /** 悔棋：撤回最近一个意图 */
  const undo = () => {
    setHistory((h) => {
      if (h.length === 0) return h;
      const prev = h[h.length - 1];
      setWorkState(prev);
      setIntents((i) => i.slice(0, -1));
      setSelected(null);
      setError('');
      return h.slice(0, -1);
    });
  };

  /** 结束回合：操作序列按规范序排序（ADD_POINT 按 coordinate 升序）、追加 SWITCH_PHASE →
   *  计算回合结束时局面 → 提交（题目移入 labeled）→ 自动下一题 */
  const finishRound = async () => {
    const q = question;
    const cur = workState;
    const start = startStateRef.current;
    if (!q || !cur || !start) return;
    if (saving) return;
    // 排序：规范序（目标兵索引非降）；本界面操作序列均为 ADD_POINT
    const sorted: PlayerIntent[] = [...intents]
      .filter((it): it is { intentType: 'ADD_POINT'; coordinate: number; amount: number } => it.intentType === 'ADD_POINT')
      .sort((a, b) => a.coordinate - b.coordinate);
    const autoEnded = cur.currentSeat !== q.seat;
    const plan: PlayerIntent[] = autoEnded ? sorted : [...sorted, { intentType: 'SWITCH_PHASE' }];
    // 从加点起点应用完整方案得到"回合结束时局面"（遇到拒绝即停——点数用尽自动结束属正常）
    let end = start;
    for (const intent of plan) {
      const r = applyIntent(end, { actor: { kind: 'PLAYER', seat: q.seat }, intent });
      if (!r.ok) break;
      end = r.state;
    }
    setSaving(true);
    setError('');
    try {
      const res = await fetch('/api/addpoint/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: q.id, endPosition: end, addpointPlan: plan }),
      });
      const data = (await res.json()) as { ok: boolean; file?: string; error?: string; labeled: number; unlabeled: number };
      if (!data.ok) throw new Error(data.error ?? '提交失败');
      setStats({ labeled: data.labeled, unlabeled: data.unlabeled });
      showToast(`已完成 ${data.file ?? q.id}（剩余 ${data.unlabeled} 题）`);
      void loadQuestion();
    } catch (e) {
      setError(`提交失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSaving(false);
    }
  };

  /** 拒绝作答：当前题目移入 trash（不再参与标注）→ 自动下一题 */
  const rejectQuestion = async () => {
    const q = question;
    if (!q || saving || loading) return;
    setSaving(true);
    setError('');
    try {
      const res = await fetch('/api/addpoint/reject', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: q.id }),
      });
      const data = (await res.json()) as { ok: boolean; file?: string; error?: string; labeled: number; unlabeled: number };
      if (!data.ok) throw new Error(data.error ?? '拒绝失败');
      setStats({ labeled: data.labeled, unlabeled: data.unlabeled });
      showToast(`已投降 ${data.file ?? q.id}（剩余 ${data.unlabeled} 题）`);
      void loadQuestion();
    } catch (e) {
      setError(`投降失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSaving(false);
    }
  };

  const backToMenu = () => {
    setMode('menu');
    setQuestion(null);
    setWorkState(null);
    setHistory([]);
    setIntents([]);
    setSelected(null);
    setError('');
    startStateRef.current = null;
  };

  // ---------- 功能菜单 ----------
  if (mode === 'menu') {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-8 bg-slate-900 p-8 text-white">
        <div className="text-center">
          <h1 className="text-2xl font-bold text-amber-300">数字领主 · 判题工作台（v3 人类标注）</h1>
          <p className="mt-2 text-sm text-slate-400">数据只从本工作台 data/ 目录读写，标注结果直接进入预训练数据管线</p>
        </div>
        <div className="flex flex-col gap-4">
          <button
            onClick={() => {
              setMode('addpoint');
              setShowHelp(true);
              void loadQuestion();
            }}
            className="rounded-lg bg-amber-700 px-10 py-4 text-lg font-semibold text-white shadow-lg transition-colors hover:bg-amber-600"
          >
            加点示范
          </button>
          <p className="text-center text-xs text-slate-500">
            已标注 {stats.labeled} · 待标注 {stats.unlabeled}
          </p>
        </div>
      </div>
    );
  }

  // ---------- 加点示范界面 ----------
  const q = question;
  const cur = workState;
  const total = stats.labeled + stats.unlabeled;
  const remaining = cur ? (cur.forces.find((f) => f.seat === q?.seat)?.points ?? 0) : 0;

  return (
    <div className="flex min-h-screen flex-col bg-slate-900 text-white">
      <header className="flex items-center justify-between border-b border-slate-700 px-6 py-2.5">
        <div>
          <h1 className="text-lg font-bold text-amber-300">
            加点示范（{stats.labeled}/{total}）
          </h1>
          {q && (
            <p className="text-sm text-slate-300">
              当前行动势力：<span className="font-semibold">{seatName(q.seat)}</span>
              <span className="mx-2 text-slate-500">·</span>
              剩余点数：<span className="font-semibold tabular-nums">{remaining}</span>
              <span className="ml-3 text-xs text-slate-500">第 {q.turn} 回合 · 来源 {q.sourceFile}</span>
            </p>
          )}
        </div>
        <div className="flex items-center gap-3">
          <button
            onClick={() => setShowHelp(true)}
            className="rounded bg-slate-700 px-3 py-1 text-sm text-slate-200 hover:bg-slate-600"
          >
            帮助
          </button>
          <button onClick={backToMenu} className="rounded bg-slate-700 px-3 py-1 text-sm text-slate-200 hover:bg-slate-600">
            退出
          </button>
        </div>
      </header>

      <main className="relative flex-1 overflow-hidden px-6 py-4 pb-14">
        {loading && (
          <div className="flex h-full items-center justify-center text-slate-400">加载题目中…</div>
        )}
        {!loading && !q && (
          <div className="flex h-full flex-col items-center justify-center gap-4 text-slate-400">
            <p>{error || '暂无未标注题目'}</p>
            <button onClick={() => void loadQuestion()} className="rounded bg-slate-700 px-4 py-1.5 text-sm hover:bg-slate-600">
              重新抽题
            </button>
          </div>
        )}
        {!loading && q && cur && (
          <div className="absolute inset-0">
            <BoardCanvas
              board={cur}
              mySeat={q.seat}
              isSpectator={false}
              fogEnabled={false}
              fogLevels={null}
              phase={cur.phase}
              selected={selected}
              onTileClick={handleTileClick}
              onTileHover={() => undefined}
              animatorRef={null}
              className="h-full w-full"
            />
            {/* 非法操作提示：棋盘内左上角浮层 */}
            {error && (
              <div className="pointer-events-none absolute left-4 top-4 max-w-sm rounded bg-slate-900/85 px-3 py-1.5 text-xs text-red-400">
                {error}
              </div>
            )}
          </div>
        )}
      </main>

      <footer className="fixed inset-x-0 bottom-0 z-40 flex items-center gap-3 border-t border-slate-700 bg-slate-900/95 px-6 py-2.5">
        <button
          onClick={undo}
          disabled={history.length === 0}
          className="rounded bg-slate-700 px-3 py-1 text-amber-300 hover:bg-slate-600 disabled:cursor-not-allowed disabled:text-slate-500"
        >
          悔棋
        </button>
        <button
          onClick={() => void finishRound()}
          disabled={!q || saving || loading}
          className="rounded bg-amber-700 px-3 py-1 text-white hover:bg-amber-600 disabled:cursor-not-allowed disabled:bg-slate-700 disabled:text-slate-500"
        >
          {saving ? '提交中…' : '提交走法'}
        </button>
        <button
          onClick={() => void rejectQuestion()}
          disabled={!q || saving || loading}
          className="rounded bg-slate-700 px-3 py-1 text-slate-200 hover:bg-slate-600 disabled:cursor-not-allowed disabled:text-slate-500"
        >
          投降
        </button>
        <button
          onClick={() => void loadQuestion()}
          disabled={loading || saving}
          className="rounded bg-slate-700 px-3 py-1 text-slate-200 hover:bg-slate-600 disabled:cursor-not-allowed disabled:text-slate-500"
        >
          下一题
        </button>
      </footer>

      {toast && (
        <div className="pointer-events-none fixed bottom-20 left-1/2 z-50 -translate-x-1/2 rounded bg-slate-800 px-4 py-2 text-sm text-amber-300 shadow-lg">
          {toast}
        </div>
      )}

      {/* 使用说明弹窗：进入加点示范时自动弹出；帮助按钮可再次打开；右上角 ✕ 关闭 */}
      {showHelp && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4">
          <div className="relative max-w-lg rounded-lg border border-slate-700 bg-slate-900 p-6 pt-8 shadow-2xl">
            <button
              onClick={() => setShowHelp(false)}
              title="关闭"
              className="absolute right-3 top-3 flex h-7 w-7 items-center justify-center rounded text-slate-400 hover:bg-slate-800 hover:text-slate-200"
            >
              ✕
            </button>
            <div className="space-y-3 text-sm leading-relaxed text-slate-200">
              <p>欢迎使用判题工作台，当前模式为加点示范模式，您需要演示当前加点阶段做出的操作。</p>
              <p>棋盘中，黄色表示据点，绿色表示平原，灰色表示山脉，蓝色表示海洋。</p>
              <p>
                如果你完成了演示，点击“提交走法”，如果你走错了，可以点击“悔棋”，如果你不想做这道题，或者认为题目难以回答，可以点“下一题”，如果你认为当前局面没有演示的价值（大劣势），可以点“投降”。
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
