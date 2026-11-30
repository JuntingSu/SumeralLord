// server.ts — 昏晓枚举观测台的只读 HTTP 服务
//
// 用法（由 scripts/viz.ts 调用）：
//   viz.ts <runDir> [--port=5174] [--host=127.0.0.1] [--runs-root=...]
//
// 路由：
//   GET /                 观测台页面
//   GET /api/runs         同级运行目录列表
//   GET /api/summary      聚合摘要（?run=<name> 切换）
// 只读：不写运行目录（索引缓存写在 temp/exhaustive-viz/）。
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RunIndexer, listRuns } from './indexer.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PAGE = path.join(HERE, 'dashboard.html');

export interface ServerOptions {
  runDir: string;
  port?: number;
  host?: string;
  runsRoot?: string;
}

interface RunEntry {
  dir: string;
  indexer: RunIndexer;
  lastUsed: number;
}

const MAX_INDEXERS = 4;

export function startVizServer(opts: ServerOptions): Promise<http.Server> {
  const port = opts.port ?? 5174;
  const host = opts.host ?? '127.0.0.1';
  const defaultDir = path.resolve(opts.runDir);
  const runsRoot = path.resolve(opts.runsRoot ?? path.dirname(defaultDir));

  const entries = new Map<string, RunEntry>();
  const started = new Set<string>();

  function entryFor(name: string): RunEntry | null {
    const existing = entries.get(name);
    if (existing) {
      existing.lastUsed = Date.now();
      return existing;
    }
    const dir = name === path.basename(defaultDir) ? defaultDir : path.join(runsRoot, name);
    if (!fs.existsSync(path.join(dir, 'meta.json'))) return null;
    const indexer = new RunIndexer(dir);
    const entry: RunEntry = { dir, indexer, lastUsed: Date.now() };
    entries.set(name, entry);
    entry.indexer.start().catch(() => {
      /* 错误写入 indexer.error */
    });
    started.add(name);
    evict();
    return entry;
  }

  function evict(): void {
    if (entries.size <= MAX_INDEXERS) return;
    const list = [...entries.entries()].sort((a, b) => a[1].lastUsed - b[1].lastUsed);
    for (const [name, entry] of list) {
      if (entries.size <= MAX_INDEXERS) break;
      if (entry.dir === defaultDir) continue;
      entry.indexer.stop();
      entries.delete(name);
      started.delete(name);
    }
  }

  entryFor(path.basename(defaultDir));

  function resolveName(raw: string | null): string {
    const requested = (raw ?? '').trim();
    if (!requested) return path.basename(defaultDir);
    if (requested === path.basename(defaultDir)) return requested;
    if (!/^[A-Za-z0-9._-]+$/.test(requested)) return path.basename(defaultDir);
    const dir = path.join(runsRoot, requested);
    if (!dir.startsWith(runsRoot + path.sep)) return path.basename(defaultDir);
    if (!fs.existsSync(path.join(dir, 'meta.json'))) return path.basename(defaultDir);
    return requested;
  }

  function json(res: http.ServerResponse, status: number, body: unknown): void {
    const text = JSON.stringify(body);
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': Buffer.byteLength(text),
    });
    res.end(text);
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? `${host}:${port}`}`);
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      json(res, 405, { ok: false, error: '只支持 GET' });
      return;
    }

    if (url.pathname === '/' || url.pathname === '/dashboard.html') {
      let html: string;
      try {
        html = fs.readFileSync(PAGE, 'utf8');
      } catch (err) {
        json(res, 500, { ok: false, error: `页面缺失：${PAGE}` });
        return;
      }
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
      });
      res.end(req.method === 'HEAD' ? undefined : html);
      return;
    }

    if (url.pathname === '/api/runs') {
      const runs = listRuns(runsRoot);
      json(res, 200, {
        ok: true,
        default: path.basename(defaultDir),
        runsRoot,
        runs,
      });
      return;
    }

    if (url.pathname === '/api/summary') {
      const name = resolveName(url.searchParams.get('run'));
      const entry = entryFor(name);
      if (!entry) {
        json(res, 404, { ok: false, error: `运行目录不存在：${name}` });
        return;
      }
      try {
        const summary = entry.indexer.summary();
        json(res, 200, summary);
      } catch (err) {
        json(res, 500, {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }

    json(res, 404, { ok: false, error: '未知路径' });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve(server);
    });
  });
}
