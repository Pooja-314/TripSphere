import { Prisma } from '@prisma/client';
import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import { AppError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';

export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction) {
  let status = 500;
  let body: { code: string; message: string; details?: unknown } = {
    code: 'INTERNAL',
    message: 'Unexpected error',
  };
  if (err instanceof AppError) {
    status = err.status;
    body = { code: err.code, message: err.message, details: err.details };
  } else if (err instanceof ZodError) {
    status = 400;
    body = { code: 'VALIDATION_ERROR', message: 'Invalid request', details: err.flatten() };
  } else if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
    status = 409;
    body = { code: 'DUPLICATE', message: 'A record with these values already exists' };
  } else if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2025') {
    status = 404;
    body = { code: 'NOT_FOUND', message: 'Resource not found' };
  } else if ((err as any)?.type === 'entity.parse.failed') {
    status = 400;
    body = { code: 'MALFORMED_JSON', message: 'Request body is not valid JSON' };
  }
  if (status >= 500) logger.error({ err, requestId: req.id }, 'unhandled error');
  res.status(status).json({ error: { ...body, requestId: req.id } });
}
