// gen-pool-selfplay.ts — 对手池自对弈批量生成（v45~v65 权重随机抽取两方；只产日志、不训练）
//
// 目的：以 train/v1 的 MCTS AI 为一局双方，各自从 v45~v65 权重池**独立随机抽取**一套 TeWeights，
//       在 train/maps 图池上自对弈，产出与 lib/driver.ts 逐字段一致的 JSONL 对局日志
//       （GAME_START / INTENT_BROADCAST×N / GAME_OVER），供下游 AI 训练取用：
//         - train/il-ppo/scripts/il-extract.ts（--dir <out> --from <offset>）
//         - train/v2/scripts/v1-games-to-samples.ts、train/v3/scripts/extract-v1-actions.ts
//       本脚本不拟合权重、不写 runs/weights、不写 runs/samples——不训练本项目任何 AI。
//
// 用法：npx tsx v1/scripts/gen-pool-selfplay.ts [--workers 7] [--games 4000] [--turns 20] [--steps 600]
//       [--simulations 300] [--temperature 3.77] [--mode sample|argmax] [--pool-min 45] [--pool-max 65]
//       [--out v1/runs/logs-v45v65[-argmax]] [--game-offset 0]
//       mode=argmax 时为确定性最优决策（τ=0 语义）；默认输出目录自动加 -argmax 后缀以区别于 sample 数据。
// 续跑：启动时扫描 <out> 内已存在的 game-NNNNNN.jsonl 并跳过（中断后重跑自动接着来）。
import { spawn, type ChildProcess } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MapPool } from '../lib/pool.js';
import { loadWeightRange, type WeightRecord } from '../lib/weights.js';
import { MAPS_DIR, TRAIN_ROOT, WEIGHTS_DIR } from '../lib/paths.js';
import type { PoolJob, PoolResult } from './pool-worker.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function get(key: string): string | undefined {
  const i = process.argv.indexOf(`--${key}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

/** --out 解析：绝对路径原样；相对路径一律相对 train/（去可选 `train/` 前缀），与调用目录无关 */
function resolveOut(raw: string): string {
  if (path.isAbsolute(raw)) return raw;
  const norm = raw.replace(/\\/g, '/').replace(/^\.\//, '');
  const rel = norm.startsWith('train/') ? norm.slice('train/'.length) : norm;
  return path.join(TRAIN_ROOT, rel);
}

interface Args {
  workers: number;
  games: number;
  turns: number;
  steps: number;
  simulations: number;
  temperature: number;
  /** 根决策模式：sample（温度采样，τ 生效）| argmax（确定性最优，τ=0 语义） */
  mode: 'argmax' | 'sample';
  poolMin: number;
  poolMax: number;
  out: string;
  gameOffset: number;
}

function parseArgs(): Args {
  const mode = (get('mode') ?? 'sample') as 'argmax' | 'sample';
  if (mode !== 'argmax' && mode !== 'sample') throw new Error(`--mode 仅支持 sample | argmax（收到 ${mode}）`);
  const poolMin = Number(get('pool-min') ?? 45);
  const poolMax = Number(get('pool-max') ?? 65);
  // 默认输出目录随模式区分（argmax 与 sample 数据分离，避免续跑误跳过已有对局）
  const defaultOut = path.join('v1', 'runs', `logs-v${poolMin}v${poolMax}${mode === 'argmax' ? '-argmax' : ''}`);
  return {
    workers: Number(get('workers') ?? 7),
    games: Number(get('games') ?? 4000),
    turns: Number(get('turns') ?? 20),
    steps: Number(get('steps') ?? 600),
    simulations: Number(get('simulations') ?? 300),
    temperature: Number(get('temperature') ?? 3.77),
    mode,
    poolMin,
    poolMax,
    out: resolveOut(get('out') ?? defaultOut),
    gameOffset: Number(get('game-offset') ?? 0),
  };
}

/** Windows 文件锁（杀毒扫描/外部打开）短暂 EBUSY/EPERM → 带退避重试落盘（同 train.ts 口径） */
function safeWrite(file: string, content: string, mode: 'append' | 'overwrite'): void {
  for (let attempt = 0; ; attempt++) {
    try {
      if (mode === 'append') appendFileSync(file, content);
      else writeFileSync(file, content);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if ((code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') && attempt < 50) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250 * (attempt + 1));
        continue;
      }
      throw err;
    }
  }
}

const gameFile = (dir: string, n: number): string => path.join(dir, `game-${String(n).padStart(6, '0')}.jsonl`);

// ---------- 启动准备 ----------
const args = parseArgs();
const pool = new MapPool(MAPS_DIR);
const weights = loadWeightRange(WEIGHTS_DIR, args.poolMin, args.poolMax);

mkdirSync(args.out, { recursive: true });

// 续跑：已存在的日志视为完成
const done = new Set<number>();
for (const f of readdirSync(args.out)) {
  const m = f.match(/^game-(\d+)\.jsonl$/);
  if (m) done.add(Number(m[1]));
}
const pending: number[] = [];
for (let g = 0; g < args.games; g++) {
  if (!done.has(args.gameOffset + g)) pending.push(g);
}

console.log(
  `[gen-pool] 输出=${args.out} 图池=${pool.size}张 权重池=v${args.poolMin}~v${args.poolMax}（${weights.length}个） ` +
    `目标=${args.games}局 已完成=${args.games - pending.length} 待跑=${pending.length} ` +
    `workers=${args.workers} 截断=${args.turns}回合/${args.steps}步 mode=${args.mode} sims=${args.simulations} τ=${args.temperature}`,
);
if (pending.length === 0) {
  console.log('[gen-pool] 无待跑对局，退出。');
  process.exit(0);
}

const draw = (): WeightRecord => weights[Math.floor(Math.random() * weights.length)];

// ---------- worker 池 ----------
interface WorkerHandle {
  child: ChildProcess;
  busy: boolean;
  job: { gameIndex: number; seatVersions: Record<number, number> } | null;
}

const countFile = path.join(args.out, 'games.csv');
if (!existsSync(countFile)) {
  safeWrite(
    countFile,
    'gameIndex,gameId,mapId,seat1Version,seat2Version,reason,winningTeam,turns,steps,rejects\n',
    'overwrite',
  );
}

const workers: WorkerHandle[] = [];
let stopped = false;
let completed = 0;
let sumElapsedMs = 0;
let sumSteps = 0;
let sumTurns = 0;
const reasonCount: Record<string, number> = { victory: 0, turn_cap: 0, step_cap: 0, stall: 0 };
const t0 = Date.now();

function spawnWorker(): WorkerHandle {
  const child = spawn(
    process.execPath,
    ['--max-old-space-size=768', '--import', 'tsx', path.join(__dirname, 'pool-worker.ts')],
    {
      cwd: path.join(__dirname, '..', '..'), // train/（解析 @dl/shared）
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
      serialization: 'advanced',
    },
  );
  const handle: WorkerHandle = { child, busy: false, job: null };
  child.on('message', (msg: PoolResult) => onResult(handle, msg));
  child.on('exit', (code) => {
    if (stopped) return;
    console.error(`[gen-pool] worker 异常退出（code=${code}），重启并重派任务`);
    const idx = workers.indexOf(handle);
    if (idx >= 0) workers.splice(idx, 1);
    if (handle.job) pending.unshift(handle.job.gameIndex); // 对局无状态，安全重派
    workers.push(spawnWorker());
    dispatch();
  });
  return handle;
}

function nextJob(): PoolJob | null {
  const gameIndex = pending.shift();
  if (gameIndex === undefined) return null;
  const a = draw();
  const b = draw();
  return {
    type: 'play',
    gameIndex,
    gameId: 'p' + String(args.gameOffset + gameIndex).padStart(6, '0'),
    map: pool.rotate(gameIndex),
    seatWeights: { 1: a.weights, 2: b.weights },
    seatVersions: { 1: a.version, 2: b.version },
    mode: args.mode,
    temperature: args.temperature,
    simulations: args.simulations,
    maxTurns: args.turns,
    maxSteps: args.steps,
    seed: 'p' + gameIndex,
  };
}

function dispatch(): void {
  if (stopped) return;
  for (const w of workers) {
    if (w.busy) continue;
    const job = nextJob();
    if (!job) {
      maybeFinish();
      return;
    }
    w.busy = true;
    w.job = { gameIndex: job.gameIndex, seatVersions: job.seatVersions };
    w.child.send(job);
  }
}

function onResult(handle: WorkerHandle, msg: PoolResult): void {
  handle.busy = false;
  const job = handle.job;
  handle.job = null;
  if (msg.type !== 'result' || !job) return;

  const n = args.gameOffset + msg.gameIndex;
  safeWrite(gameFile(args.out, n), msg.log.map((l) => JSON.stringify(l)).join('\n') + '\n', 'overwrite');
  const sv = job.seatVersions;
  safeWrite(
    countFile,
    `${msg.gameIndex},${'p' + String(n).padStart(6, '0')},${msg.stats.mapId},v${sv[1]},v${sv[2]},` +
      `${msg.stats.reason},${msg.stats.winningTeam ?? -1},${msg.stats.turns},${msg.stats.steps},${msg.stats.rejects}\n`,
    'append',
  );

  completed++;
  sumElapsedMs += msg.elapsedMs;
  sumSteps += msg.stats.steps;
  sumTurns += msg.stats.turns;
  reasonCount[msg.stats.reason] = (reasonCount[msg.stats.reason] ?? 0) + 1;

  if (completed % 50 === 0 || completed === args.games) {
    const avgGameS = sumElapsedMs / completed / 1000;
    const etaS = (avgGameS * pending.length) / Math.max(1, args.workers);
    const wallS = (Date.now() - t0) / 1000;
    console.log(
      `[gen-pool] 进度 ${completed}/${args.games}（已用 ${(wallS / 60).toFixed(1)}min，` +
        `单局均值 ${avgGameS.toFixed(1)}s，剩余预估 ${(etaS / 60).toFixed(1)}min）` +
        ` rate=${(completed / Math.max(1, wallS) * 60).toFixed(1)}局/min`,
    );
  }
  dispatch();
}

let exitRequested = false;
function stopAll(): void {
  stopped = true;
  exitRequested = true;
  for (const w of workers) {
    try {
      w.child.kill();
    } catch {
      /* 忽略 */
    }
  }
  setTimeout(() => process.exit(0), 500);
}

function maybeFinish(): void {
  if (stopped || exitRequested) return;
  if (pending.length === 0 && workers.every((w) => !w.busy)) {
    console.log(
      `\n[gen-pool] 完成：${completed} 局（mode=${args.mode}）→ ${args.out}\n` +
        `  结局分布：胜利 ${reasonCount.victory} / 回合截断 ${reasonCount.turn_cap} / 步数截断 ${reasonCount.step_cap}` +
        (reasonCount.stall ? ` / 死局终止 ${reasonCount.stall}` : '') +
        `\n` +
        `  均值：回合 ${(sumTurns / Math.max(1, completed)).toFixed(1)} / 步 ${(sumSteps / Math.max(1, completed)).toFixed(1)}` +
        ` / 单局耗时 ${(sumElapsedMs / Math.max(1, completed) / 1000).toFixed(1)}s\n` +
        `  溯源：${countFile}\n` +
        `  下游：npx tsx il-ppo/scripts/il-extract.ts --dir ${path.relative(TRAIN_ROOT, args.out) || '.'} --from ${args.gameOffset}`,
    );
    stopAll();
  }
}

for (let i = 0; i < args.workers; i++) workers.push(spawnWorker());
dispatch();

process.on('SIGINT', () => {
  console.log('\n[gen-pool] 收到中断——不再派发新对局，等在途对局结束后退出（已写日志保留，重跑自动续跑）。');
  stopped = true;
  if (workers.every((w) => !w.busy)) {
    process.exit(0);
  }
  // 等在途回传后自然结束（onResult 的 dispatch 已因 stopped 短路）
  const timer = setInterval(() => {
    if (workers.every((w) => !w.busy)) {
      clearInterval(timer);
      process.exit(0);
    }
  }, 500);
});
