import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../db.js';
import { audit } from '../lib/audit.js';
import { conflict, notFound } from '../lib/errors.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { cancelReservation, processRefund } from '../services/reservations.js';

export const router = Router();
router.use(authenticate, requireRole('SUPPORT_AGENT', 'ADMIN'));
const uuid = z.string().uuid();

router.get('/bookings', async (req, res) => {
  const q = z
    .object({ reference: z.string().trim().max(20).optional(), email: z.string().trim().max(200).optional() })
    .refine((x) => x.reference || x.email, 'Provide reference or email')
    .parse(req.query);
  const rows = await prisma.reservation.findMany({
    where: {
      ...(q.reference ? { reference: q.reference.toUpperCase() } : {}),
      ...(q.email ? { guestEmail: { equals: q.email, mode: 'insensitive' } } : {}),
    },
    include: { property: { select: { name: true, city: true } } },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
  await audit(prisma, req, 'support.lookup', 'Reservation', rows[0]?.id ?? 'none', {
    reference: q.reference,
    hasEmail: !!q.email,
    results: rows.length,
  });
  res.json(rows);
});

router.get('/bookings/:id', async (req, res) => {
  const id = uuid.parse(req.params.id);
  const r = await prisma.reservation.findUnique({
    where: { id },
    include: {
      property: { select: { name: true, city: true, timezone: true, checkInTime: true } },
      roomType: { select: { name: true } },
      user: { select: { id: true, email: true, fullName: true } },
      payments: true,
      refunds: true,
      hold: true,
    },
  });
  if (!r) throw notFound('Reservation');
  const auditTrail = await prisma.auditLog.findMany({
    where: {
      OR: [
        { entityId: id },
        { entityId: { in: [...r.payments.map((p) => p.id), ...r.refunds.map((x) => x.id), r.holdId] } },
      ],
    },
    include: { actor: { select: { email: true, role: true } } },
    orderBy: { createdAt: 'asc' },
  });
  res.json({ ...r, auditTrail });
});

/** Identity check before discussing a booking with a caller. Never reveals which field mismatched. */
router.post('/bookings/:id/verify', async (req, res) => {
  const body = z
    .object({ guestEmail: z.string().email(), guestName: z.string().trim().min(2) })
    .parse(req.body);
  const r = await prisma.reservation.findUnique({ where: { id: uuid.parse(req.params.id) } });
  if (!r) throw notFound('Reservation');
  const verified =
    r.guestEmail.toLowerCase() === body.guestEmail.toLowerCase() &&
    r.guestName.trim().toLowerCase() === body.guestName.toLowerCase();
  await audit(
    prisma,
    req,
    verified ? 'support.verified' : 'support.verification_failed',
    'Reservation',
    r.id,
  );
  res.json({ verified });
});

router.post('/bookings/:id/cancel', async (req, res) => {
  const body = z
    .object({ reason: z.string().trim().min(3).max(300), waiveFee: z.boolean().default(false) })
    .parse(req.body);
  res.json(
    await cancelReservation(req, uuid.parse(req.params.id), `[support] ${body.reason}`, body.waiveFee),
  );
});

router.get('/refunds', async (req, res) => {
  const q = z.object({ status: z.enum(['PENDING', 'SUCCEEDED', 'FAILED']).optional() }).parse(req.query);
  res.json(
    await prisma.refund.findMany({
      where: q.status ? { status: q.status } : {},
      include: { reservation: { select: { reference: true, guestName: true, currency: true } } },
      orderBy: { createdAt: 'desc' },
      take: 100,
    }),
  );
});

/** Re-queue a FAILED refund (dead-lettered after max attempts) once the provider issue is resolved. */
router.post('/refunds/:id/retry', async (req, res) => {
  const id = uuid.parse(req.params.id);
  const reset = await prisma.refund.updateMany({
    where: { id, status: 'FAILED' },
    data: { status: 'PENDING', attempts: 0, lastError: null },
  });
  if (!reset.count) throw conflict('INVALID_STATE', 'Only FAILED refunds can be retried');
  await prisma.failedJob.updateMany({
    where: { queue: 'refunds', resolvedAt: null, payload: { path: ['refundId'], equals: id } },
    data: { resolvedAt: new Date() },
  });
  await audit(prisma, req, 'refund.manual_retry', 'Refund', id);
  res.json(await processRefund(id));
});
