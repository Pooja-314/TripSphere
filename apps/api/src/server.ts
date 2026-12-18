import { createApp } from './app.js';
import { config } from './config.js';
import { prisma } from './db.js';
import { logger } from './lib/logger.js';
import { closeQueues } from './queues.js';
import { expireHolds, reconcilePendingPayments, retryPendingRefunds } from './services/reservations.js';

// No Redis = no worker: run the DB sweepers in-process so holds still expire and refunds still retry.
if (!config.REDIS_URL && !config.isTest) {
  const sweep = () =>
    Promise.all([expireHolds(), retryPendingRefunds(), reconcilePendingPayments()]).catch((err) =>
      logger.warn({ err }, 'inline sweep failed'),
    );
  setInterval(sweep, 30_000).unref();
  logger.warn('REDIS_URL not set: queues disabled, running sweepers inside the API process');
}

const server = createApp().listen(config.PORT, () => logger.info({ port: config.PORT }, 'api listening'));

// Graceful shutdown: stop accepting, finish in-flight requests, then close pools.
let stopping = false;
for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, () => {
    if (stopping) return;
    stopping = true;
    logger.info({ sig }, 'shutting down');
    server.close(async () => {
      await closeQueues().catch(() => undefined);
      await prisma.$disconnect();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 15_000).unref();
  });
}
