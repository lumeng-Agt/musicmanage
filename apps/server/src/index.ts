import Fastify from 'fastify';
import cors from '@fastify/cors';
import { registerRoutes } from './routes.js';
import { library } from './lib/libraryService.js';
import { DATA_DIR } from './store/jsonStore.js';
import { journal } from './jobs/journal.js';
import { safeSync } from './sync/safeSync.js';

const PORT = Number(process.env.PORT ?? 8787);
const HOST = process.env.HOST ?? '127.0.0.1';

const app = Fastify({
  logger: {
    level: process.env.LOG_LEVEL ?? 'info',
    transport:
      process.env.NODE_ENV === 'production'
        ? undefined
        : { target: 'pino-pretty', options: { translateTime: 'HH:MM:ss', ignore: 'pid,hostname' } },
  },
});

/**
 * 只允许本机前端跨域。这个服务托管着平台登录态，
 * 绝不能对任意来源放开 CORS。
 */
const allowedOrigins = new Set([
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:4173',
  'http://127.0.0.1:4173',
  ...(process.env.CORS_ORIGINS?.split(',').map((s) => s.trim()).filter(Boolean) ?? []),
]);

await app.register(cors, {
  origin: (origin, callback) => {
    if (!origin || allowedOrigins.has(origin)) {
      callback(null, true);
      return;
    }
    // 用 error.statusCode 标记为 403，避免被上层当成服务器故障记成 500。
    // 跨域被拒是「不允许」，不是「服务坏了」，日志里必须能区分。
    const error = new Error(`CORS 拒绝来源: ${origin}`) as Error & { statusCode?: number };
    error.statusCode = 403;
    callback(error, false);
  },
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
});

/**
 * 容错 JSON 解析：很多「无参数」的动作接口（remap / test-ai / reset-mock）
 * 前端会带着 Content-Type: application/json 但不发 body，
 * Fastify 默认会以 400 拒绝。这里把空 body 视为 {}。
 */
app.addContentTypeParser(
  'application/json',
  { parseAs: 'string' },
  (_request, body, done) => {
    const raw = typeof body === 'string' ? body.trim() : '';
    if (!raw) {
      done(null, {});
      return;
    }
    try {
      done(null, JSON.parse(raw));
    } catch {
      const error = new Error('请求体不是合法 JSON') as Error & { statusCode?: number };
      error.statusCode = 400;
      done(error);
    }
  },
);

app.setErrorHandler((error: unknown, request, reply) => {
  const err = error as Error & { statusCode?: number };
  request.log.error({ err }, 'request failed');
  const status = err.statusCode && err.statusCode >= 400 ? err.statusCode : 500;
  reply.code(status).send({
    error: status >= 500 ? 'INTERNAL_ERROR' : 'REQUEST_ERROR',
    message: err.message,
  });
});

await registerRoutes(app);

await journal.recover();
await safeSync.recover();
const seed = await library.ensureSeeded().catch((error) => {
  app.log.error({ err: error }, '曲库未加载，保留原文件；可通过快照恢复');
  return { seeded: false, count: 0 };
});

await app.listen({ port: PORT, host: HOST });
app.log.info(
  `数据目录: ${DATA_DIR}${seed.seeded ? ` (首次启动，已灌入 ${seed.count} 首 Mock)` : ''}`,
);
app.log.info(`API 就绪: http://${HOST}:${PORT}/api/health`);

const shutdown = async (signal: string) => {
  app.log.info(`收到 ${signal}，正在关闭...`);
  await app.close();
  process.exit(0);
};
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
