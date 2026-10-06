import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** v3 人类标注工作台根（本配置文件在 train/v3/human/）。数据只从 data/ 读写。 */
const HUMAN_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'human');
const DATA_ROOT = path.join(HUMAN_ROOT, 'data');
const ADDPOINT_DIR = path.join(DATA_ROOT, 'addpoint');
const UNLABELED_DIR = path.join(ADDPOINT_DIR, 'unlabeled');
const LABELED_DIR = path.join(ADDPOINT_DIR, 'labeled');
const TRASH_DIR = path.join(ADDPOINT_DIR, 'trash');

/** json 文件列表（不含隐藏文件） */
function jsonFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith('.json') && !f.startsWith('.'));
}

/**
 * 写盘通道（仅 vite dev 模式；构建产物无这些端点，README 注明）：
 *  GET  /api/addpoint/count   → 计数（labeled / unlabeled）
 *  GET  /api/addpoint/pick    → 从 unlabeled 随机抽一个题目 + 计数（labeled / unlabeled）
 *  POST /api/addpoint/submit  → 回填 endPosition + addpointPlan → 写入 labeled、从 unlabeled 移除
 *  POST /api/addpoint/reject  → 拒绝作答：题目从 unlabeled 移入 trash
 */
const saver: Plugin = {
  name: 'v3-human-saver',
  configureServer(server) {
    const countPayload = () => {
      const labeled = jsonFiles(LABELED_DIR).length;
      const unlabeled = jsonFiles(UNLABELED_DIR).length;
      return { labeled, unlabeled };
    };

    server.middlewares.use('/api/addpoint/count', (_req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ ok: true, ...countPayload() }));
    });

    server.middlewares.use('/api/addpoint/pick', (_req, res) => {
      const { labeled, unlabeled } = countPayload();
      const files = unlabeled > 0 ? jsonFiles(UNLABELED_DIR).filter((f) => !f.startsWith('.')) : [];
      if (files.length === 0) {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ ok: true, question: null, labeled, unlabeled: 0 }));
        return;
      }
      const pick = files[Math.floor(Math.random() * files.length)];
      const file = path.join(UNLABELED_DIR, pick);
      try {
        const question = JSON.parse(fs.readFileSync(file, 'utf8'));
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ ok: true, question, labeled, unlabeled: files.length }));
      } catch (e) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ ok: false, error: String(e) }));
      }
    });

    server.middlewares.use('/api/addpoint/submit', (req, res, next) => {
      if (req.method !== 'POST') return next();
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        try {
          const { id, endPosition, addpointPlan } = JSON.parse(body) as {
            id: string;
            endPosition: unknown;
            addpointPlan: unknown;
          };
          if (!id || typeof id !== 'string') throw new Error('缺少 id');
          const src = path.join(UNLABELED_DIR, `${id}.json`);
          if (!fs.existsSync(src)) throw new Error(`题目不存在（可能已提交）：${id}`);
          const question = JSON.parse(fs.readFileSync(src, 'utf8'));
          question.endPosition = endPosition;
          question.addpointPlan = addpointPlan;
          question.labeledAt = new Date().toISOString();
          fs.mkdirSync(LABELED_DIR, { recursive: true });
          fs.writeFileSync(path.join(LABELED_DIR, `${id}.json`), JSON.stringify(question, null, 2));
          fs.rmSync(src);
          const labeled = jsonFiles(LABELED_DIR).length;
          const unlabeled = jsonFiles(UNLABELED_DIR).length;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ ok: true, file: `${id}.json`, labeled, unlabeled }));
        } catch (e) {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ ok: false, error: String(e) }));
        }
      });
    });
    server.middlewares.use('/api/addpoint/reject', (req, res, next) => {
      if (req.method !== 'POST') return next();
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        try {
          const { id } = JSON.parse(body) as { id: string };
          if (!id || typeof id !== 'string') throw new Error('缺少 id');
          const src = path.join(UNLABELED_DIR, `${id}.json`);
          if (!fs.existsSync(src)) throw new Error(`题目不存在（可能已提交）：${id}`);
          fs.mkdirSync(TRASH_DIR, { recursive: true });
          fs.renameSync(src, path.join(TRASH_DIR, `${id}.json`));
          const labeled = jsonFiles(LABELED_DIR).length;
          const unlabeled = jsonFiles(UNLABELED_DIR).length;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ ok: true, file: `${id}.json`, labeled, unlabeled }));
        } catch (e) {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ ok: false, error: String(e) }));
        }
      });
    });
  },
};

export default defineConfig({
  plugins: [react(), tailwindcss(), saver],
  resolve: {
    alias: {
      // 服务器部署：使用随程序上传的独立 @dl/shared（LF 归一化副本，与当前分支一致）
      '@dl/shared': '/root/human/packages/shared/src/index.ts',
    },
  },
  server: {
    host: '0.0.0.0',
    port: 5181,
    // 项目自包含：shared 在 /root/human/packages 内 → 放行整个项目根（显式覆盖 vite 默认 allow 列表）
    fs: { allow: ['/root/human'] },
    // data/ 是标注数据读写目录（提交时文件移动/删除会触发 vite 全量重载，打断标注流程）→ 排除监听
    watch: {
      ignored: ['**/data/**'],
    },
  },
});
