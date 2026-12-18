import type { Role } from '@prisma/client';
import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { prisma } from '../db.js';
import { AppError, forbidden } from '../lib/errors.js';

export async function authenticate(req: Request, _res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) throw new AppError(401, 'UNAUTHENTICATED', 'Missing bearer token');
  let payload: jwt.JwtPayload;
  try {
    payload = jwt.verify(header.slice(7), config.JWT_ACCESS_SECRET, {
      algorithms: ['HS256'],
    }) as jwt.JwtPayload;
  } catch {
    throw new AppError(401, 'INVALID_TOKEN', 'Access token is invalid or expired');
  }
  // DB check so role changes and deactivation apply immediately, not after token expiry.
  const user = await prisma.user.findUnique({
    where: { id: payload.sub! },
    select: { id: true, role: true, email: true, isActive: true },
  });
  if (!user?.isActive) throw new AppError(401, 'INVALID_TOKEN', 'Account is not active');
  req.user = { id: user.id, role: user.role, email: user.email };
  next();
}

export const requireRole =
  (...roles: Role[]) =>
  (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user || !roles.includes(req.user.role)) throw forbidden(`Requires role: ${roles.join(' or ')}`);
    next();
  };
