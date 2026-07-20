import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';

import Fastify from 'fastify';
import cors from '@fastify/cors';
import compress from '@fastify/compress';
import fastifyStatic from '@fastify/static';

import { CelestrakClient } from './celestrak.js';
import { CatalogService } from './catalog.js';
import { CONSTELLATIONS, REGIME_META, OBJECT_TYPE_META } from './groups.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '0.0.0.0';
const CACHE_DIR = process.env.CACHE_DIR || path.join(ROOT, 'data', 'cache');

const app = Fastify({
  logger: {
    level: process.env.LOG_LEVEL || 'info',
    transport: process.stdout.isTTY
      ? { target: 'pino-pretty', options: { translateTime: 'HH:MM:ss', ignore: 'pid,hostname' } }
      : undefined,
  },
});

await app.register(cors, { origin: true });
// 全目錄 JSON 約 6.7MB，壓縮後降到 1MB 出頭，對首次載入差別很大。
await app.register(compress, { global: true, threshold: 1024 });

const client = new CelestrakClient({ cacheDir: CACHE_DIR, logger: app.log });
await client.init();
const catalog = new CatalogService({ client, logger: app.log });

app.get('/api/health', async () => ({
  status: 'ok',
  time: new Date().toISOString(),
  catalogLoaded: catalog.snapshot != null,
  catalogCount: catalog.snapshot?.count ?? 0,
}));

/** 前端啟動時先打這支，拿到分類定義後即可先把 UI 骨架畫出來。 */
app.get('/api/meta', async () => ({
  constellations: CONSTELLATIONS.map(({ key, label, color, priority }) => ({
    key,
    label,
    color,
    priority,
  })),
  regimes: REGIME_META,
  objectTypes: OBJECT_TYPE_META,
}));

/** 完整軌道目錄。前端拿一次就在本地做所有篩選，不需要反覆查詢。 */
app.get('/api/catalog', async (request, reply) => {
  const force = request.query.force === '1';
  try {
    const snap = await catalog.get({ force });
    // 目錄一天只會實質變動幾次，讓瀏覽器也快取一段時間。
    reply.header('Cache-Control', 'public, max-age=900');
    return snap;
  } catch (err) {
    app.log.error({ err: err.message }, '目錄建立失敗');
    return reply.code(503).send({
      error: '軌道目錄暫時無法取得',
      detail: err.message,
    });
  }
});

// 正式部署時由同一個服務吐出前端靜態檔，開發時則由 Vite dev server 負責。
const distDir = path.join(ROOT, 'web', 'dist');
if (existsSync(distDir)) {
  await app.register(fastifyStatic, { root: distDir });
  app.setNotFoundHandler((request, reply) => {
    if (request.url.startsWith('/api/')) {
      return reply.code(404).send({ error: 'Not found' });
    }
    return reply.sendFile('index.html');
  });
  app.log.info({ distDir }, '同時提供前端靜態檔');
}

await app.listen({ port: PORT, host: HOST });

// 開機後立刻預熱目錄，讓第一位使用者不用等那 6.7MB 的抓取。
catalog.get().catch((err) => app.log.error({ err: err.message }, '目錄預熱失敗'));
