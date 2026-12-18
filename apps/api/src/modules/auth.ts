import { createHash, randomBytes, randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { Router, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import jwt, { type SignOptions } from 'jsonwebtoken';
import { z } from 'zod';
import { config } from '../config.js';
import { prisma } from '../db.js';
import { audit } from '../lib/audit.js';
import { AppError } from '../lib/errors.js';
import { authenticate } from '../middleware/auth.js';

export const router = Router();
const COOKIE = 'ts_refresh';
const hash = (t: string) => createHash('sha256').update(t).digest('hex');
export const password = z
  .string()
  .min(10, 'At least 10 characters')
  .max(128)
  .regex(/[a-z]/, 'Needs a lowercase letter')
  .regex(/[A-Z]/, 'Needs an uppercase letter')
  .regex(/\d/, 'Needs a digit');
const publicUser = {
  id: true,
  email: true,
  fullName: true,
  phone: true,
  role: true,
  createdAt: true,
} as const;

const authLimiter = rateLimit({
  windowMs: 15 * 60_000,
  limit: config.AUTH_RATE_LIMIT_PER_15MIN,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skipSuccessfulRequests: true, // brute-force signal is failures; successful logins don't burn the budget
  message: { error: { code: 'RATE_LIMITED', message: 'Too many attempts, try again later' } },
});

const DUMMY_HASH = bcrypt.hashSync('timing-equaliser', config.BCRYPT_ROUNDS);
export const hashPassword = (p: string) => bcrypt.hash(p, config.BCRYPT_ROUNDS);

function accessToken(user: { id: string; role: string }) {
  return jwt.sign({ role: user.role }, config.JWT_ACCESS_SECRET, {
    subject: user.id,
    expiresIn: config.ACCESS_TOKEN_TTL as SignOptions['expiresIn'],
    algorithm: 'HS256',
  });
}

async function issueRefresh(res: Response, userId: string, familyId: string = randomUUID()) {
  const token = randomBytes(48).toString('base64url');
  const row = await prisma.refreshToken.create({
    data: {
      userId,
      familyId,
      tokenHash: hash(token),
      expiresAt: new Date(Date.now() + config.REFRESH_TOKEN_DAYS * 86_400_000),
    },
  });
  res.cookie(COOKIE, token, {
    httpOnly: true,
    secure: config.isProd && config.COOKIE_INSECURE !== 'true',
    sameSite: 'strict',
    path: '/api/auth',
    maxAge: config.REFRESH_TOKEN_DAYS * 86_400_000,
  });
  return row;
}

async function session(res: Response, user: { id: string; role: string }) {
  await issueRefresh(res, user.id);
  return {
    accessToken: accessToken(user),
    user: await prisma.user.findUnique({ where: { id: user.id }, select: publicUser }),
  };
}

router.post('/register', authLimiter, async (req, res) => {
  const body = z
    .object({
      email: z.string().email().max(200).toLowerCase(),
      password,
      fullName: z.string().trim().min(2).max(100),
      phone: z.string().max(20).optional(),
    })
    .parse(req.body);
  const user = await prisma.user.create({
    data: {
      email: body.email,
      fullName: body.fullName,
      phone: body.phone,
      passwordHash: await hashPassword(body.password),
    }, // role defaults to TRAVELER
  });
  await audit(
    prisma,
    { id: req.id, user: { id: user.id, role: user.role, email: user.email } },
    'user.registered',
    'User',
    user.id,
  );
  res.status(201).json(await session(res, user));
});

router.post('/login', authLimiter, async (req, res) => {
  const body = z
    .object({ email: z.string().email().toLowerCase(), password: z.string().max(128) })
    .parse(req.body);
  const user = await prisma.user.findUnique({ where: { email: body.email } });
  // Same error and similar timing for unknown email vs wrong password.
  const ok = await bcrypt.compare(body.password, user?.passwordHash ?? DUMMY_HASH);
  if (!user || !ok || !user.isActive) {
    await audit(prisma, { id: req.id }, 'auth.login_failed', 'User', user?.id ?? 'unknown', {
      email: body.email,
    });
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect');
  }
  await audit(
    prisma,
    { id: req.id, user: { id: user.id, role: user.role, email: user.email } },
    'auth.login',
    'User',
    user.id,
  );
  res.json(await session(res, user));
});

router.post('/refresh', authLimiter, async (req, res) => {
  const token: string | undefined = req.cookies?.[COOKIE];
  if (!token) throw new AppError(401, 'NO_REFRESH_TOKEN', 'Not signed in');
  const row = await prisma.refreshToken.findUnique({
    where: { tokenHash: hash(token) },
    include: { user: true },
  });
  if (!row) throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Session is invalid');
  // Atomic single use: only one concurrent refresh can flip revokedAt from NULL.
  const used = await prisma.refreshToken.updateMany({
    where: { id: row.id, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  if (used.count === 0) {
    // Reuse of a rotated token = likely theft. Kill the whole family.
    await prisma.refreshToken.updateMany({
      where: { familyId: row.familyId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    await audit(prisma, { id: req.id }, 'auth.refresh_reuse_detected', 'User', row.userId, {
      familyId: row.familyId,
    });
    res.clearCookie(COOKIE, { path: '/api/auth' });
    throw new AppError(401, 'REFRESH_TOKEN_REUSED', 'Session revoked, please sign in again');
  }
  if (row.expiresAt < new Date() || !row.user.isActive)
    throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Session expired');
  const next = await issueRefresh(res, row.userId, row.familyId);
  await prisma.refreshToken.update({ where: { id: row.id }, data: { replacedById: next.id } });
  res.json({
    accessToken: accessToken(row.user),
    user: await prisma.user.findUnique({ where: { id: row.userId }, select: publicUser }),
  });
});

router.post('/logout', async (req, res) => {
  const token: string | undefined = req.cookies?.[COOKIE];
  if (token)
    await prisma.refreshToken.updateMany({
      where: { tokenHash: hash(token), revokedAt: null },
      data: { revokedAt: new Date() },
    });
  res.clearCookie(COOKIE, { path: '/api/auth' });
  res.status(204).end();
});

router.get('/me', authenticate, async (req, res) => {
  res.json(await prisma.user.findUnique({ where: { id: req.user!.id }, select: publicUser }));
});

router.patch('/me', authenticate, async (req, res) => {
  const body = z
    .object({
      fullName: z.string().trim().min(2).max(100).optional(),
      phone: z.string().max(20).nullable().optional(),
    })
    .strict()
    .parse(req.body);
  const user = await prisma.user.update({ where: { id: req.user!.id }, data: body, select: publicUser });
  await audit(prisma, req, 'user.profile_updated', 'User', user.id, { fields: Object.keys(body) });
  res.json(user);
});

router.post('/change-password', authenticate, authLimiter, async (req, res) => {
  const body = z.object({ currentPassword: z.string(), newPassword: password }).parse(req.body);
  const user = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.id } });
  if (!(await bcrypt.compare(body.currentPassword, user.passwordHash)))
    throw new AppError(400, 'INVALID_PASSWORD', 'Current password is incorrect');
  await prisma.user.update({
    where: { id: user.id },
    data: { passwordHash: await hashPassword(body.newPassword) },
  });
  await prisma.refreshToken.updateMany({
    where: { userId: user.id, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  await audit(prisma, req, 'auth.password_changed', 'User', user.id);
  res.json(await session(res, user));
});
