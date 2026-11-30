// annotate.ts — 启动本地标注工作台
//
//   npx tsx exhaustive/scripts/annotate.ts <runDir> [--port=5173] [--by=human] [--map=<map.json>]
//
// 只读方面：RunStore.open(runDir) 首次重放 + events.jsonl 增量 tail
// 写入方面：向 <runDir>/events.jsonl 追加 human / unable 事件（与 label.ts 同格式）
// 单实例：<runDir>/.annotate.lock（进程存活检测；异常退出后手动删锁）
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { MapFullData } from '@dl/shared';
import { createAnnotationServer, listen } from '../lib/annotation/server.js';
import type { RunMeta } from '../lib/store.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');

function arg(name: string, fallback?: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (hit) return hit.slice(name.length + 3);
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : fallback;
}

function resolvePath(p: string): string {
  if (path.isAbsolute(p)) return p;
  const fromCwd = path.resolve(process.cwd(), p);
  if (fs.existsSync(fromCwd)) return fromCwd;
  return path.resolve(REPO_ROOT, p);
}

function loadTerrain(file: string): number[] {
  const map = JSON.parse(fs.readFileSync(file, 'utf8')) as MapFullData;
  return map.battlefield.map((t) => t[0]);
}

/** 单实例锁：lock 里的 pid 仍存活则拒绝启动 */
function acquireLock(runDir: string, by: string): string {
  const lock = path.join(runDir, '.annotate.lock');
  if (fs.existsSync(lock)) {
    let pid = 0;
    try {
      pid = Number((JSON.parse(fs.readFileSync(lock, 'utf8')) as { pid?: number }).pid);
    } catch {
      // 锁文件损坏：当作失效锁覆盖
    }
    if (pid > 0) {
      let alive = false;
      try {
        process.kill(pid, 0);
        alive = true;
      } catch (err) {
        alive = (err as NodeJS.ErrnoException).code === 'EPERM';
      }
      if (alive) {
        throw new Error(
          `已有工作台实例在运行（pid=${pid}）：${lock}\n` +
            '同一运行目录只允许一个标注进程（events.jsonl 是双写追加）。如确认已退出，删除该锁文件后重试。',
        );
      }
    }
  }
  fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, by, at: new Date().toISOString() }));
  return lock;
}

function releaseLock(lock: string): void {
  try {
    if (fs.existsSync(lock)) fs.unlinkSync(lock);
  } catch {
    // 忽略
  }
}

async function main(): Promise<void> {
  const runArg = process.argv[2];
  if (!runArg || runArg.startsWith('--')) {
    console.error('usage: annotate.ts <runDir> [--port=5173] [--by=human] [--map=<map.json>]');
    process.exit(1);
  }
  const runDir = resolvePath(runArg);
  const metaFile = path.join(runDir, 'meta.json');
  if (!fs.existsSync(metaFile)) throw new Error(`缺少 meta.json：${metaFile}（先用 run.ts 建库）`);
  const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8')) as RunMeta;

  const mapArg = arg('map') ?? meta.map.path;
  const mapFile = resolvePath(mapArg);
  if (!fs.existsSync(mapFile)) throw new Error(`地图不存在：${mapFile}`);

  const port = Number(arg('port', '5173'));
  const by = arg('by', 'human')!;
  const host = arg('host', '127.0.0.1')!;

  // 地图内容校验：尺寸对了但内容变了（例如删 seat3）时必须能发现
  const mapBytes = fs.readFileSync(mapFile);
  const sha = createHash('sha256').update(mapBytes).digest('hex');
  if (meta.map.sha256) {
    if (meta.map.sha256 !== sha) {
      throw new Error(`地图 sha256 与 meta 不符：\n  meta: ${meta.map.sha256}\n  实际: ${sha}\n（地图被改过，枚举结果的身份已不能保证）`);
    }
  } else {
    console.warn(`[annotate] meta.map.sha256 缺失；当前地图 sha256=${sha}（建议 run.ts 落盘该字段）`);
  }

  const terrain = loadTerrain(mapFile);
  if (terrain.length !== meta.map.rows * meta.map.columns) {
    throw new Error(`地形长度 ${terrain.length} 与 meta 尺寸 ${meta.map.rows}×${meta.map.columns} 不符`);
  }

  const lock = acquireLock(runDir, by);
  process.on('exit', () => releaseLock(lock));

  const runLock = path.join(runDir, '.run.lock');
  if (fs.existsSync(runLock)) {
    console.warn('[annotate] 检测到 .run.lock：枚举器可能正在运行；两者同时写 events.jsonl 有撕裂风险，建议等它结束再标注。');
  }

  const server = createAnnotationServer({ runDir, port, host, by, terrain });
  const url = await listen(server, port, host);

  console.log(`[annotate] run   ${runDir}（${meta.run}）`);
  console.log(`[annotate] map   ${mapFile}（${meta.map.rows}×${meta.map.columns}, sha256=${sha.slice(0, 12)}…）`);
  console.log(`[annotate] open  ${url}`);
  console.log(`[annotate] by    ${by}`);
  console.log('[annotate] Ctrl+C 退出');

  const shutdown = (): void => {
    releaseLock(lock);
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

void main().catch((err) => {
  console.error('[annotate] 启动失败：', err instanceof Error ? err.message : err);
  process.exit(1);
});
