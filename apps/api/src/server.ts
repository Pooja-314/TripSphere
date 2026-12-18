import { createApp } from './app.js';
import { config } from './config.js';
import { prisma } from './db.js';
import { logger } from './lib/logger.js';
import { closeQueues } from './queues.js';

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
