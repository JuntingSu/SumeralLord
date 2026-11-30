// viz.ts — 启动枚举观测台（只读）
//
//   npx tsx train/exhaustive/scripts/viz.ts <runDir> [--port=5174] [--host=127.0.0.1]
//
// 页面会实时读取 events.jsonl / nodes.bin 的增量，并把索引缓存写到
// temp/exhaustive-viz/；不会修改运行目录。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startVizServer } from '../viz/server.js';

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

const runArg = process.argv[2];
if (!runArg || runArg.startsWith('--')) {
  console.error(
    'usage: viz.ts <runDir> [--port=5174] [--host=127.0.0.1] [--runs-root=<dir>]',
  );
  process.exit(1);
}

const runDir = resolvePath(runArg);
if (!fs.existsSync(path.join(runDir, 'meta.json'))) {
  console.error(`[viz] 不是有效的运行目录（缺少 meta.json）：${runDir}`);
  process.exit(1);
}

const port = Number(arg('port', '5174'));
const host = arg('host', '127.0.0.1')!;
const runsRoot = arg('runs-root');

startVizServer({ runDir, port, host, runsRoot: runsRoot ? resolvePath(runsRoot) : undefined })
  .then((server) => {
    const url = `http://${host}:${port}/`;
    console.log(`[viz] run   ${runDir}`);
    console.log(`[viz] open  ${url}`);
    console.log('[viz] 只读：索引缓存写在 temp/exhaustive-viz/');
    console.log('[viz] Ctrl+C 退出');
    const shutdown = (): void => {
      server.close(() => process.exit(0));
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  })
  .catch((err) => {
    console.error('[viz] 启动失败：', err instanceof Error ? err.message : err);
    process.exit(1);
  });
