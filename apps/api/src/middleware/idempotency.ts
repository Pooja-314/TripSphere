import { createHash } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { prisma } from '../db.js';
import { AppError } from '../lib/errors.js';

/**
 * Idempotency-Key for state-changing booking calls. The key row is inserted *before* the handler runs,
 * so two concurrent duplicates cannot both execute: the loser sees the unique-constraint conflict.
 */
export async function idempotent(req: Request, res: Response, next: NextFunction) {
  const key = req.header('Idempotency-Key');
  if (!key || !/^[\w-]{8,100}$/.test(key))
    throw new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header (8-100 chars) is required');
  const userId = req.user!.id;
  const requestHash = createHash('sha256')
    .update(`${req.method} ${req.originalUrl} ${JSON.stringify(req.body ?? {})}`)
    .digest('hex');
  try {
    await prisma.idempotencyKey.create({ data: { userId, key, requestHash } });
  } catch (e: any) {
    if (e?.code !== 'P2002') throw e;
    const existing = await prisma.idempotencyKey.findUnique({ where: { userId_key: { userId, key } } });
    if (!existing) throw e;
    if (existing.requestHash !== requestHash)
      throw new AppError(422, 'IDEMPOTENCY_KEY_REUSED', 'Idempotency-Key was used with a different request');
    if (existing.statusCode == null)
      throw new AppError(409, 'REQUEST_IN_PROGRESS', 'Original request still in progress');
    res.setHeader('Idempotent-Replayed', 'true');
    return res.status(existing.statusCode).json(existing.responseBody);
  }
  const json = res.json.bind(res);
  res.json = (body: unknown) => {
    const done =
      res.statusCode >= 500
        ? prisma.idempotencyKey.delete({ where: { userId_key: { userId, key } } }) // allow retry after server error
        : prisma.idempotencyKey.update({
            where: { userId_key: { userId, key } },
            data: { statusCode: res.statusCode, responseBody: body as object },
          });
    done.catch(() => undefined).finally(() => json(body));
    return res;
  };
  next();
}
