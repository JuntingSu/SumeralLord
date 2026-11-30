// annotation/server.ts — 本地标注工作台（node:http，无第三方依赖）
//
//   GET  /                 工作台页面
//   GET  /app.js /style.css 静态资源
//   GET  /api/meta         运行信息 / 计数（不构建棋盘）
//   GET  /api/items        待标注局面（?status=all&limit=&offset=）
//   POST /api/label        { node, verdict: '优'|'劣'|'无法评价' }
//
// 读：RunStore.open（首次）+ events 增量 tail；写：human / unable 事件（与 label.ts 同格式）。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AnnotationView, type Verdict } from './view.js';

const UI_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../ui');

export interface ServerOptions {
  runDir: string;
  port: number;
  host?: string;
  /** 标注人标识，写进 events.jsonl 的 human/unable 事件 */
  by: string;
  /** 地图线性地形（工作台渲染用；地图固定） */
  terrain: number[];
}

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function json(res: http.ServerResponse, code: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
  });
  res.end(text);
}

function readBody(req: http.IncomingMessage, limit = 1 << 20): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function serveStatic(res: http.ServerResponse, file: string): void {
  const full = path.join(UI_DIR, file);
  if (!full.startsWith(UI_DIR) || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
    json(res, 404, { error: 'not found' });
    return;
  }
  const ext = path.extname(full).toLowerCase();
  const body = fs.readFileSync(full);
  res.writeHead(200, {
    'content-type': CONTENT_TYPES[ext] ?? 'application/octet-stream',
    'cache-control': 'no-store',
    'content-length': body.length,
  });
  res.end(body);
}

const clampInt = (raw: string | null, def: number, min: number, max: number): number => {
  const n = raw === null ? NaN : Number(raw);
  if (!Number.isFinite(n)) return def;
  return Math.max(min, Math.min(max, Math.trunc(n)));
};

export function createAnnotationServer(opts: ServerOptions): http.Server {
  const view = new AnnotationView(opts.runDir, opts.terrain);
  const host = opts.host ?? '127.0.0.1';
  // 同一端口上的三种常见来源（浏览器同源 POST 会带 Origin）
  const allowedOrigins = new Set([
    `http://127.0.0.1:${opts.port}`,
    `http://localhost:${opts.port}`,
    `http://${host}:${opts.port}`,
  ]);

  return http.createServer((req, res) => {
    void (async () => {
      try {
        const url = new URL(req.url ?? '/', `http://${req.headers.host ?? host}`);
        const route = url.pathname;

        if (req.method === 'GET' && (route === '/' || route === '/index.html')) {
          serveStatic(res, 'index.html');
          return;
        }
        if (req.method === 'GET' && (route === '/app.js' || route === '/style.css')) {
          serveStatic(res, route.slice(1));
          return;
        }

        if (req.method === 'GET' && route === '/api/meta') {
          const m = view.meta();
          json(res, 200, {
            run: m.run,
            map: { rows: m.rows, columns: m.columns },
            counts: view.counts(), // 只算计数，不构建棋盘
            by: opts.by,
            error: m.error ?? null,
          });
          return;
        }

        if (req.method === 'GET' && route === '/api/items') {
          const all = url.searchParams.get('status') === 'all';
          const limit = clampInt(url.searchParams.get('limit'), 200, 1, 1000);
          const offset = clampInt(url.searchParams.get('offset'), 0, 0, 1_000_000);
          const snap = view.snapshot(all, limit, offset);
          json(res, 200, {
            run: snap.run,
            counts: snap.counts,
            items: snap.items,
            total: snap.total,
            offset: snap.offset,
            limit: snap.limit,
            skipped: snap.skipped,
            error: snap.error ?? null,
          });
          return;
        }

        if (req.method === 'POST' && route === '/api/label') {
          // 只接受 JSON：挡住 text/plain 的跨站简单请求
          const ct = String(req.headers['content-type'] ?? '').toLowerCase();
          if (!ct.startsWith('application/json')) {
            json(res, 415, { error: 'content-type 必须是 application/json' });
            return;
          }
          const origin = req.headers.origin;
          if (origin && !allowedOrigins.has(origin)) {
            json(res, 403, { error: `不允许的来源 ${origin}` });
            return;
          }

          let body: { node?: number; verdict?: string };
          try {
            body = JSON.parse(await readBody(req)) as { node?: number; verdict?: string };
          } catch {
            json(res, 400, { error: 'JSON 解析失败' });
            return;
          }
          const node = Number(body.node);
          const verdict = body.verdict ?? '';
          if (!Number.isInteger(node) || node < 0) {
            json(res, 400, { error: 'node 非法' });
            return;
          }
          if (verdict !== '优' && verdict !== '劣' && verdict !== '无法评价') {
            json(res, 400, { error: 'verdict 必须是 优 / 劣 / 无法评价' });
            return;
          }
          view.submit(node, verdict as Verdict, opts.by);
          json(res, 200, { ok: true, node, verdict });
          return;
        }

        json(res, 404, { error: 'not found' });
      } catch (err) {
        json(res, 409, { error: (err as Error).message });
      }
    })();
  });
}

export function listen(server: http.Server, port: number, host = '127.0.0.1'): Promise<string> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const addr = server.address();
      const p = typeof addr === 'object' && addr ? addr.port : port;
      resolve(`http://${host}:${p}`);
    });
  });
}

export { UI_DIR };
