import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import client from 'prom-client';
import swaggerUi from 'swagger-ui-express';
import YAML from 'yaml';
import { config } from './config.js';
import { prisma } from './db.js';
import { emailMode } from './integrations/email.js';
import { logger } from './lib/logger.js';
import { errorHandler } from './middleware/errors.js';
import { router as admin } from './modules/admin.js';
import { router as auth } from './modules/auth.js';
import { router as bookings } from './modules/bookings.js';
import { router as manager } from './modules/manager.js';
import { router as support } from './modules/support.js';
import { redis } from './queues.js';
import { handlePaymentWebhook } from './services/reservations.js';

export const openapi = YAML.parse(readFileSync(resolve(process.cwd(), 'openapi.yaml'), 'utf8')); // cwd = apps/api in dev, tests and Docker;

client.collectDefaultMetrics();
const httpDuration = new client.Histogram({
  name: 'http_request_duration_seconds',
  help: 'HTTP latency',
  labelNames: ['method', 'route', 'status'],
  buckets: [0.01, 0.05, 0.1, 0.3, 1, 3],
});

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  if (config.TRUST_PROXY) app.set('trust proxy', config.TRUST_PROXY);

  app.use((req, res, next) => {
    const incoming = req.header('x-request-id');
    req.id = incoming && /^[\w-]{8,64}$/.test(incoming) ? incoming : randomUUID();
    res.setHeader('x-request-id', req.id);
    const end = httpDuration.startTimer({ method: req.method });
    res.on('finish', () => end({ route: req.route?.path ?? 'unmatched', status: res.statusCode }));
    next();
  });
  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => (req as express.Request).id,
      autoLogging: { ignore: (req) => req.url === '/health' },
    }),
  );
  app.use(helmet());
  app.use(
    cors({
      origin: config.CORS_ORIGINS.split(',').map((s) => s.trim()),
      credentials: true,
      methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'],
      allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key', 'X-Request-Id'],
    }),
  );

  // Webhook needs the exact raw bytes for HMAC verification, so it is mounted before express.json().
  app.post(
    '/api/webhooks/payments',
    express.raw({ type: 'application/json', limit: '64kb' }),
    async (req, res) => {
      res.json(
        await handlePaymentWebhook(Buffer.from(req.body).toString('utf8'), req.header('x-sandbox-signature')),
      );
    },
  );

  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());
  app.use(
    '/api',
    rateLimit({
      windowMs: 60_000,
      limit: config.RATE_LIMIT_PER_MIN,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      // shortcut: in-memory store is per instance; move to a Redis store when running >1 API replica.
      message: { error: { code: 'RATE_LIMITED', message: 'Too many requests' } },
    }),
  );

  app.get('/health', (_req, res) => res.json({ status: 'ok' }));
  app.get('/ready', async (_req, res) => {
    const checks: Record<string, string> = {};
    try {
      await prisma.$queryRaw`SELECT 1`;
      checks.database = 'ok';
    } catch {
      checks.database = 'down';
    }
    checks.redis = !redis ? 'disabled' : redis.status === 'ready' ? 'ok' : 'down';
    try {
      const r = await fetch(`${config.PRICING_URL}/health`, { signal: AbortSignal.timeout(1500) });
      checks.pricing = r.ok ? 'ok' : 'down';
    } catch {
      checks.pricing = 'down';
    }
    checks.email = emailMode;
    const ready = checks.database === 'ok' && checks.pricing === 'ok' && checks.redis !== 'down';
    res.status(ready ? 200 : 503).json({ status: ready ? 'ready' : 'degraded', checks });
  });
  app.get('/metrics', async (req, res) => {
    // Metrics are internal: only reachable with the internal key (or from the private network in compose).
    if (config.isProd && req.header('x-internal-key') !== config.INTERNAL_API_KEY)
      return res.status(404).end();
    res.type(client.register.contentType).send(await client.register.metrics());
  });
  app.get('/openapi.json', (_req, res) => res.json(openapi));
  app.use('/docs', swaggerUi.serve, swaggerUi.setup(openapi));

  app.use('/api/auth', auth);
  app.use('/api/manager', manager);
  app.use('/api/support', support);
  app.use('/api/admin', admin);
  app.use('/api', bookings);

  app.use((req, res) =>
    res.status(404).json({
      error: { code: 'NOT_FOUND', message: `No route ${req.method} ${req.path}`, requestId: req.id },
    }),
  );
  app.use(errorHandler);
  return app;
}
