import type { Request } from 'express';
import { prisma, type Tx } from '../db.js';

export function audit(
  db: Tx | typeof prisma,
  req: Pick<Request, 'id' | 'user'> | null,
  action: string,
  entityType: string,
  entityId: string,
  metadata: Record<string, unknown> = {},
) {
  return db.auditLog.create({
    data: {
      actorId: req?.user?.id ?? null,
      action,
      entityType,
      entityId,
      metadata: metadata as object,
      requestId: req?.id ? String(req.id) : null,
    },
  });
}
