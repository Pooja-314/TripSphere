/** Background worker: emails, refunds, sandbox webhook delivery, hold expiry, refund/payment reconciliation. */
import { Worker, type Job } from 'bullmq';
import { config } from './config.js';
import { prisma } from './db.js';
import { sendEmail } from './integrations/email.js';
import { signWebhook } from './integrations/payments.js';
import { logger } from './lib/logger.js';
import { closeQueues, redis, scheduleRepeatables } from './queues.js';
import {
  expireHolds,
  processRefund,
  reconcilePendingPayments,
  retryPendingRefunds,
} from './services/reservations.js';

if (!redis) throw new Error('REDIS_URL is required for the worker');

const handlers: Record<string, (job: Job) => Promise<unknown>> = {
  email: (job) => sendEmail(job.data.to, job.data.subject, job.data.text),
  refunds: (job) => processRefund(job.data.refundId),
  webhooks: async (job) => {
    const res = await fetch(job.data.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-sandbox-signature': signWebhook(job.data.body) },
      body: job.data.body,
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`webhook delivery failed: ${res.status}`);
  },
  maintenance: async (job) => {
    if (job.name === 'expire-holds')
      return { expired: await expireHolds(), reconciled: await reconcilePendingPayments() };
    if (job.name === 'retry-refunds') return { retried: await retryPendingRefunds() };
  },
};

const workers = Object.entries(handlers).map(([queue, fn]) => {
  const w = new Worker(queue, fn, { connection: redis!, concurrency: 5 });
  w.on('failed', async (job, err) => {
    logger.warn({ queue, job: job?.name, attempts: job?.attemptsMade, err: err.message }, 'job failed');
    if (job && job.attemptsMade >= (job.opts.attempts ?? 1)) {
      await prisma.failedJob
        .create({
          data: {
            queue,
            jobName: job.name,
            payload: job.data,
            error: err.message,
            attempts: job.attemptsMade,
          },
        })
        .catch(() => undefined);
    }
  });
  return w;
});

await scheduleRepeatables();
logger.info({ queues: Object.keys(handlers), env: config.NODE_ENV }, 'worker started');

for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, async () => {
    logger.info({ sig }, 'worker draining');
    await Promise.all(workers.map((w) => w.close())); // waits for active jobs
    await closeQueues();
    await prisma.$disconnect();
    process.exit(0);
  });
}
