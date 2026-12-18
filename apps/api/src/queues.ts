import { Queue, type JobsOptions } from 'bullmq';
import { Redis } from 'ioredis';
import { config } from './config.js';
import { logger } from './lib/logger.js';

// Redis/BullMQ only schedules and triggers work. PostgreSQL stays the source of truth: if Redis is down,
// pending refunds and expired holds are still found by the DB sweepers when it returns.
export const QUEUES = ['email', 'refunds', 'webhooks', 'maintenance'] as const;
export type QueueName = (typeof QUEUES)[number];

export const redis = config.REDIS_URL ? new Redis(config.REDIS_URL, { maxRetriesPerRequest: null }) : null;
const queues = redis ? Object.fromEntries(QUEUES.map((q) => [q, new Queue(q, { connection: redis })])) : null;

const defaults: JobsOptions = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 2000 },
  removeOnComplete: 1000,
  removeOnFail: 5000,
};

export async function enqueue(queue: QueueName, name: string, data: object, opts: JobsOptions = {}) {
  if (!queues) return false;
  try {
    await queues[queue]!.add(name, data, { ...defaults, ...opts });
    return true;
  } catch (err) {
    logger.warn({ err, queue, name }, 'enqueue failed; DB sweeper will pick the work up');
    return false;
  }
}

export async function scheduleRepeatables() {
  if (!queues) return;
  await queues.maintenance!.upsertJobScheduler('expire-holds', { every: 30_000 }, { name: 'expire-holds' });
  await queues.maintenance!.upsertJobScheduler('retry-refunds', { every: 60_000 }, { name: 'retry-refunds' });
}

export async function closeQueues() {
  if (queues) await Promise.all(Object.values(queues).map((q) => q.close()));
  await redis?.quit();
}
