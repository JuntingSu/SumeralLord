// run.ts — 启动/继续枚举
// 用法：tsx exhaustive/scripts/run.ts <map.json> <runDir> [--N=20] [--capPos=1000] [--capDraw=20000]
//        [--K=10] [--capRounds=20] [--autoHigh=0.7] [--autoLow=-0.3] [--seed=1] [--maxItems=N] [--batch=1]
//        [--watch] [--pollMs=1000] [--maxPending=200] [--onLimit=abandon|request] [--maxLines=1000000]
//        [--maxRssMB=6000] [--recycleAtLines=0] [--autoNewRun] [--maxRuns=4]
//        [--winMoves=N] [--winMovesOn=bad|good] [--winMovesBar=parent|high]
//        [--winMovesFrom=0] [--winMovesTo=12] [--winMovesSamples=64] [--winMovesBudget=100000]
//
// 默认：跑完当前可做的工作项就退出。
// --watch：常驻。没有工作项时每秒轮询 events.jsonl；工作台写入新标注后自动重开吸收并继续，
//          永不自行退出（Ctrl+C 结束）。
// --maxPending：人工队列背压，待标注达到该数量就暂停枚举等标注（0 = 不限）。
// --onLimit：撞 N 回合上限且代判未命中时，abandon = 标未定义并放弃该路径（默认），request = 请求人工。
// --maxLines：全局线数预算，累计线数达到后不再产生新线（0 = 不限）。
// --maxRssMB：内存保护，进程 RSS 超过该值就暂停枚举（0 = 不限）。图全在内存里，它才是真实上限。
// --recycleAtLines：分段回收，每累计这么多条线就 flush→换进程，seed/batch 各加一后继续（0 = 不回收）。
//                  落在磁盘上的 nodes/edges/actions/events 全部保留，位置身份与标签不丢。
// --winMoves：对被标「劣」的节点（= 行动方占优）再找 N 个「行动方回合末打分更高」的走法，
//             建成子局面并连边；其中分数也过 autoJudgeHigh 的才标「优」。默认 0 = 关闭。
//             --winMovesBar=parent 用该节点自身打分做底线（默认），high 用 0.4。
// --autoNewRun：本段装满（maxLines 用完或 RSS 到 maxRssMB）时自动新开一段 run（<dir>-r2、-r3…），
//              种子加一、进程重开，最多 --maxRuns 段（默认 4）。段之间不共享位置身份与标签。
// 注意：resume 时命令行显式给出的参数会覆盖 meta.search 里的历史值（便于中途调阈值/预算）。
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { initState } from '@dl/shared';
import type { MapFullData } from '@dl/shared';
import { DEFAULT_PARAMS, type Params } from '../lib/params.js';
import { RunStore, type RunMeta } from '../lib/store.js';
import { hashState } from '../lib/identity.js';
import { Scheduler } from '../lib/scheduler.js';

function arg(name: string, def: string): string {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : def;
}
function has(name: string): boolean {
  return process.argv.some((a) => a === `--${name}` || a.startsWith(`--${name}=`));
}

const mapPath = process.argv[2];
const dir = process.argv[3];
if (!mapPath || !dir) {
  console.error('usage: run.ts <map.json> <runDir> [--N=20] [--capPos=1000] [--capDraw=20000] [--K=10] [--capRounds=20] [--autoScore=0.7] [--seed=1] [--maxItems=N] [--batch=1] [--watch] [--pollMs=1000]');
  process.exit(1);
}

/** 只覆盖命令行显式给出的参数；resume 时其余沿用 meta.search */
function cliOverrides(): Partial<Params> {
  const o: Partial<Params> = {};
  if (has('N')) o.N = Number(arg('N', '0'));
  if (has('capPos')) o.capPos = Number(arg('capPos', '0'));
  if (has('capDraw')) o.capDraw = Number(arg('capDraw', '0'));
  if (has('K')) o.K = Number(arg('K', '0'));
  if (has('autoScore')) {
    const v = Number(arg('autoScore', '0'));
    o.autoJudgeHigh = v;
    o.autoJudgeLow = -v;
  }
  if (has('autoHigh')) o.autoJudgeHigh = Number(arg('autoHigh', '0'));
  if (has('autoLow')) o.autoJudgeLow = Number(arg('autoLow', '0'));
  if (has('onLimit')) o.onLimit = arg('onLimit', 'abandon') === 'request' ? 'request' : 'abandon';
  if (has('maxLines')) o.maxLines = Number(arg('maxLines', '0'));
  if (has('winMoves')) o.winMoves = Number(arg('winMoves', '0'));
  if (has('winMovesOn')) o.winMovesOn = arg('winMovesOn', 'bad') === 'good' ? 'good' : 'bad';
  if (has('winMovesBar')) o.winMovesBar = arg('winMovesBar', 'parent') === 'high' ? 'high' : 'parent';
  if (has('winMovesFrom')) o.winMovesFrom = Number(arg('winMovesFrom', '0'));
  if (has('winMovesTo')) o.winMovesTo = Number(arg('winMovesTo', '12'));
  if (has('winMovesSamples')) o.winMovesSamples = Number(arg('winMovesSamples', '64'));
  if (has('winMovesBudget')) o.winMovesBudget = Number(arg('winMovesBudget', '100000'));
  if (has('capRounds')) o.capRounds = Number(arg('capRounds', '0'));
  if (has('seed')) o.seed = Number(arg('seed', '0'));
  return o;
}
const overrides = cliOverrides();
const params: Params = { ...DEFAULT_PARAMS, ...overrides };

const maxItems = Number(arg('maxItems', 'Infinity'));
const batch = Number(arg('batch', '1'));
const watch = process.argv.includes('--watch');
const pollMs = Math.max(200, Number(arg('pollMs', '1000')));
/** 人工队列背压：待标注达到该数量就暂停枚举，等工作台消化（0 = 不限） */
const maxPending = Number(arg('maxPending', '200'));
/** 内存保护：进程 RSS 超过该值就暂停枚举（0 = 不限）。图全在内存里，真实上限由它决定，不是磁盘 */
const maxRssMB = Number(arg('maxRssMB', '6000'));
/** 分段回收：每累计这么多条线就把进程换掉（flush → 新进程重放 → 新 seed/batch 继续）；0 = 不回收 */
const recycleAtLines = Number(arg('recycleAtLines', '0'));
/** 自动新开一段 run：本段装满（预算用完或内存到顶）时，换新目录 + 新种子继续；段与段互不共享位置身份 */
const autoNewRun = process.argv.includes('--autoNewRun');
const maxRuns = Number(arg('maxRuns', '4'));
/** 当前是第几段（1 起）；也可从目录名 -rN 推断 */
const dirRunIndex = /-r(\d+)$/.exec(path.basename(dir));
const runIndex = Number(arg('runIndex', dirRunIndex ? dirRunIndex[1]! : '1'));

const eventsFile = path.join(dir, 'events.jsonl');
const sizeOf = (p: string): number => {
  try {
    return fs.statSync(p).size;
  } catch {
    return 0;
  }
};

function openOrCreate(): RunStore {
  if (fs.existsSync(path.join(dir, 'meta.json'))) {
    const store = RunStore.open(dir);
    console.log(`[run] 继续 ${dir}：nodes=${store.nodeCount} edges=${store.edgeCount}`);
    return store;
  }
  const mapBytes = fs.readFileSync(mapPath);
  const map = JSON.parse(mapBytes.toString('utf8')) as MapFullData;
  const seats = map.player_list.map((p) => p.seat);
  const rootState = initState({
    map,
    seatAssignments: seats.map((s) => ({ seat: s, playerId: 9000 + s, isAI: false })),
    seed: String(params.seed),
    timeSettings: { stepTime: 60, gameTime: 600, additionalTime: 0 },
  }).state;
  const meta: RunMeta = {
    v: 1,
    run: path.basename(dir),
    map: {
      path: mapPath,
      sha256: createHash('sha256').update(mapBytes).digest('hex'),
      rows: map.row,
      columns: map.column,
      seats,
    },
    engine: { rules: 'rules-v2' },
    identity: { v: 1, pointsMax: params.pointsMax, hash: 'sha256-128' },
    score: { v: 1, kind: 'doom+ratio' },
    search: params,
    rootId: 0,
    rootState,
  };
  const store = RunStore.create(dir, meta);
  console.log(`[run] 新建 ${dir}：root=${hashState(rootState, params.pointsMax).join(',')}`);
  return store;
}

function effectiveParams(store: RunStore): Params {
  return { ...DEFAULT_PARAMS, ...store.meta.search, ...overrides };
}

function report(store: RunStore, sched: Scheduler, stats: ReturnType<Scheduler['run']>): void {
  console.log('[stats]', JSON.stringify(stats));
  const pending = sched.pendingRequests();
  console.log(`[pending] ${pending.length} 条待标注`);
  for (const p of pending.slice(0, 10)) console.log(`  node=${p.node} turn=${p.turn} key=${store.keyOf(p.node)}`);
  if (pending.length > 10) console.log(`  ... 其余 ${pending.length - 10} 条`);
  console.log(`[total] nodes=${store.nodeCount} edges=${store.edgeCount}`);
}

fs.mkdirSync(dir, { recursive: true });

if (!watch) {
  // 一次性模式：跑完就退出
  const runLock = path.join(dir, '.run.lock');
  fs.writeFileSync(runLock, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
  process.on('exit', () => {
    try {
      fs.rmSync(runLock, { force: true });
    } catch {
      /* 忽略 */
    }
  });
  if (fs.existsSync(path.join(dir, '.annotate.lock'))) {
    console.warn('[run] 检测到 .annotate.lock：工作台可能正在运行；本轮不会看到运行期间的新标注，结束后请再 run 一次（或用 --watch）。');
  }
  const store = openOrCreate();
  const runParams = effectiveParams(store);
  const sched = new Scheduler(store, runParams, runParams.seed, batch, false);
  const stats = sched.run(maxItems);
  store.close();
  report(store, sched, stats);
} else {
  // 常驻模式：与工作台共存，轮询 events.jsonl 吸收新标注
  const watchLock = path.join(dir, '.watch.lock');
  fs.writeFileSync(watchLock, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
  let store = openOrCreate();
  let runParams = effectiveParams(store);
  let sched = new Scheduler(store, runParams, runParams.seed, batch, true);
  let baseline = sizeOf(eventsFile);
  console.log(
    `[watch] 常驻模式已启动（poll=${pollMs}ms, maxPending=${maxPending}, maxRssMB=${maxRssMB}）；参数 N=${runParams.N} capPos=${runParams.capPos} autoHigh=${runParams.autoJudgeHigh} autoLow=${runParams.autoJudgeLow} onLimit=${runParams.onLimit} maxLines=${runParams.maxLines}`,
  );

  const shutdown = (): void => {
    try {
      store.close();
      fs.rmSync(watchLock, { force: true });
    } catch {
      /* 忽略 */
    }
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  let lastBeat = Date.now();
  let budgetLogged = false;
  let rssLogged = false;
  let exhaustedLogged = false;

  // 回收：flush 后换一个新进程继续（图/标签/工作项全部从磁盘重建），顺便把 seed/batch 各加一，
  // 这样新一代的 deriveSeed(seed,node,round) 与 previous 不同，不会把上一段抽过的线再抽一遍。
  let nextRecycle =
    recycleAtLines > 0 ? (Math.floor(store.lineCount / recycleAtLines) + 1) * recycleAtLines : 0;
  const recycle = (reason: string): never => {
    const nextSeed = (runParams.seed ?? 1) + 1;
    const nextBatch = batch + 1;
    console.log(
      `[watch] 回收（${reason}）· lines=${store.lineCount} nodes=${store.nodeCount} rss=${Math.round(process.memoryUsage.rss() / 1048576)}MB → 新进程 seed=${nextSeed} batch=${nextBatch}`,
    );
    try {
      store.flush();
      store.close();
      fs.rmSync(watchLock, { force: true });
    } catch {
      /* 忽略 */
    }
    const passthrough = process.argv
      .slice(1)
      .filter((a) => !a.startsWith('--seed=') && !a.startsWith('--batch='));
    const child = spawn(
      process.execPath,
      [...process.execArgv, ...passthrough, `--seed=${nextSeed}`, `--batch=${nextBatch}`],
      { detached: true, stdio: 'inherit', cwd: process.cwd() },
    );
    child.unref();
    process.exit(0);
  };

  // 自动新开一段：新目录（<base>-r<k>）+ 种子加一 + 全新进程（顺带把内存清零）。
  // 段与段之间位置身份不共享：同一局面在 r1 和 r2 是两个节点，优/劣不跨段传播。
  const nextRun = (reason: string): never => {
    const base = path.basename(dir).replace(/-r\d+$/, '');
    const parent = path.dirname(dir);
    let k = runIndex + 1;
    while (fs.existsSync(path.join(parent, `${base}-r${k}`, 'meta.json'))) k++;
    const nextDir = path.join(parent, `${base}-r${k}`);
    const nextSeed = (runParams.seed ?? 1) + 1;
    console.log(
      `[watch] 新开一段（${reason}）· ${path.basename(dir)} → ${path.basename(nextDir)} (${k}/${maxRuns}) · seed=${nextSeed} · 上段 lines=${store.lineCount} nodes=${store.nodeCount}`,
    );
    try {
      store.flush();
      store.close();
      fs.rmSync(watchLock, { force: true });
    } catch {
      /* 忽略 */
    }
    const passthrough = process.argv
      .slice(1)
      .filter((a) => !a.startsWith('--seed=') && !a.startsWith('--batch=') && !a.startsWith('--runIndex='));
    passthrough[2] = nextDir; // slice(1) 后：[script, mapPath, runDir, ...flags]
    const child = spawn(
      process.execPath,
      [...process.execArgv, ...passthrough, `--seed=${nextSeed}`, '--batch=1', `--runIndex=${k}`],
      { detached: true, stdio: 'inherit', cwd: process.cwd() },
    );
    child.unref();
    process.exit(0);
  };
  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

  for (;;) {
    // 外部（工作台）写了新事件 → 重开吸收标签，重新建立调度器
    if (sizeOf(eventsFile) > baseline) {
      store.close();
      store = RunStore.open(dir);
      runParams = effectiveParams(store);
      sched = new Scheduler(store, runParams, runParams.seed, batch, true);
      baseline = sizeOf(eventsFile);
      console.log(`[watch] 吸收外部事件：nodes=${store.nodeCount}，待标注=${sched.pendingRequests().length}`);
      continue;
    }

    const prevWork = sched.statsSoFar.workProcessed;

    // 人工队列背压：枚举速度远超人速（每分钟数百条请求），队列满就停下等标注，
    // 标注事件会触发上面的重开分支并自动恢复。枚举本身仍然不会自行收口。
    if (maxPending > 0) {
      const pend = sched.pendingRequests().length;
      if (pend >= maxPending) {
        if (Date.now() - lastBeat > 30_000) {
          console.log(`[watch] 背压暂停 · 待标注=${pend} ≥ ${maxPending} · nodes=${store.nodeCount}`);
          lastBeat = Date.now();
        }
        await sleep(pollMs);
        continue;
      }
    }

    // 全局线数预算：达到后停下，不再产生新线（标注仍可继续吸收）
    const budget = runParams.maxLines ?? 0;
    const budgetHit = budget > 0 && store.lineCount >= budget;
    const rssMB = maxRssMB > 0 ? process.memoryUsage.rss() / 1048576 : 0;
    const rssHit = maxRssMB > 0 && rssMB > maxRssMB;

    // 一段装不下（预算用完 / 图把内存撑满）→ 可以自动开下一段：全新 run 目录、种子加一、进程重开
    if ((budgetHit || rssHit) && autoNewRun && runIndex < maxRuns) {
      nextRun(budgetHit ? `lines=${store.lineCount}/${budget}` : `rss=${Math.round(rssMB)}MB > ${maxRssMB}MB`);
    }

    if (budgetHit) {
      if (!budgetLogged) {
        console.log(`[watch] 预算用完 · lines=${store.lineCount}/${budget} · nodes=${store.nodeCount} · 待标注=${sched.pendingRequests().length}`);
        budgetLogged = true;
        lastBeat = Date.now();
      }
      await sleep(pollMs);
      continue;
    }

    // 分段回收：到点就把进程换掉（磁盘上什么都不丢），用新种子接着抽没走过的分支
    if (recycleAtLines > 0 && store.lineCount >= nextRecycle) {
      recycle(`lines=${store.lineCount} ≥ ${nextRecycle}`);
    }

    // 内存保护：RSS 到顶就停（磁盘还有空间也用不上了——图必须整张在内存里）
    if (rssHit) {
      if (!rssLogged) {
        console.log(`[watch] 内存保护暂停 · rss=${Math.round(rssMB)}MB > ${maxRssMB}MB · lines=${store.lineCount} · nodes=${store.nodeCount}`);
        rssLogged = true;
        lastBeat = Date.now();
      }
      await sleep(pollMs);
      continue;
    }

    const stats = sched.run(1);
    store.flush();
    baseline = sizeOf(eventsFile);

    // 注意用「本次增量」判断；stats 是累计值，用它判断会变成无休眠空转
    if (stats.workProcessed - prevWork > 0) {
      console.log(
        `[watch] work=${stats.workProcessed} lines=${store.lineCount} nodes=${store.nodeCount} pending=${sched.pendingRequests().length} rss=${Math.round(process.memoryUsage.rss() / 1048576)}MB`,
      );
      lastBeat = Date.now();
      continue; // 队列还有活，连续跑
    }

    // 空闲且没有工作项、也没有待标注 → 本段已穷尽（不是"在等活"）
    const pendNow = sched.pendingRequests().length;
    if (!sched.hasWork() && pendNow === 0) {
      if (autoNewRun && runIndex < maxRuns) nextRun(`本段穷尽 · lines=${store.lineCount}`);
      if (!exhaustedLogged) {
        console.log(`[watch] 本段穷尽 · lines=${store.lineCount} nodes=${store.nodeCount}`);
        exhaustedLogged = true;
        lastBeat = Date.now();
      }
      await sleep(pollMs);
      continue;
    }

    // 空闲：保持存活，定期心跳
    if (Date.now() - lastBeat > 30_000) {
      console.log(`[watch] idle · nodes=${store.nodeCount} · 待标注=${pendNow}`);
      lastBeat = Date.now();
    }
    await sleep(pollMs);
  }
}
