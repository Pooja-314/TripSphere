import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../db.js';
import { addDays, fromDbDate, isoDate, nightsBetween } from '../lib/dates.js';
import { AppError, forbidden, notFound } from '../lib/errors.js';
import { TEST_TOKENS } from '../integrations/payments.js';
import { pricing } from '../integrations/pricing.js';
import { authenticate } from '../middleware/auth.js';
import { idempotent } from '../middleware/idempotency.js';
import * as engine from '../services/reservations.js';

export const router = Router();
const uuid = z.string().uuid();

// ---- public catalogue (writes live in manager/admin modules)
router.get('/properties/:idOrSlug', async (req, res) => {
  const key = req.params.idOrSlug;
  const p = await prisma.property.findFirst({
    where: { status: 'ACTIVE', ...(uuid.safeParse(key).success ? { id: key } : { slug: key }) },
    include: {
      manager: { select: { fullName: true } },
      roomTypes: {
        where: { isActive: true },
        include: { ratePlans: { where: { isActive: true }, orderBy: { baseRate: 'asc' } } },
        orderBy: { name: 'asc' },
      },
    },
  });
  if (!p) throw notFound('Property');
  res.json(p);
});

/** Per-room availability calendar (public, used by the date picker). */
router.get('/room-types/:id/calendar', async (req, res) => {
  const id = uuid.parse(req.params.id);
  const q = z
    .object({ from: isoDate, days: z.coerce.number().int().min(1).max(90).default(60) })
    .parse(req.query);
  const rows = await prisma.roomInventory.findMany({
    where: { roomTypeId: id, date: { gte: new Date(q.from), lt: new Date(addDays(q.from, q.days)) } },
    orderBy: { date: 'asc' },
  });
  res.json(
    rows.map((r) => ({
      date: fromDbDate(r.date),
      available: Math.max(r.totalUnits - r.heldUnits - r.bookedUnits, 0),
      total: r.totalUnits,
    })),
  );
});

router.use(authenticate);

// ---- holds
const holdBody = z
  .object({
    ratePlanId: uuid,
    checkIn: isoDate,
    checkOut: isoDate,
    adults: z.number().int().min(1).max(16),
    children: z.number().int().min(0).max(10).default(0),
    units: z.number().int().min(1).max(8).default(1),
  })
  .refine(
    (b) => nightsBetween(b.checkIn, b.checkOut) >= 1 && nightsBetween(b.checkIn, b.checkOut) <= 30,
    'Stay must be 1-30 nights',
  )
  .refine(
    (b) => b.checkIn >= addDays(new Date().toISOString().slice(0, 10), -1),
    'Check-in cannot be in the past',
  );

router.post('/holds', idempotent, async (req, res) => {
  const hold = await engine.createHold(req, holdBody.parse(req.body));
  res.status(201).json(hold);
});

router.get('/holds/:id', async (req, res) => {
  const hold = await prisma.inventoryHold.findUnique({
    where: { id: uuid.parse(req.params.id) },
    include: {
      roomType: {
        include: {
          property: {
            select: {
              id: true,
              name: true,
              slug: true,
              city: true,
              images: true,
              checkInTime: true,
              timezone: true,
            },
          },
        },
      },
      ratePlan: true,
      reservation: true,
    },
  });
  if (!hold) throw notFound('Hold');
  if (hold.userId !== req.user!.id) throw forbidden();
  res.json(hold);
});

router.delete('/holds/:id', async (req, res) => {
  res.json(await engine.releaseHold(req, uuid.parse(req.params.id)));
});

// ---- reservations
const guest = z.object({
  holdId: uuid,
  guestName: z.string().trim().min(2).max(100),
  guestEmail: z.string().email().max(200),
  guestPhone: z
    .string()
    .regex(/^[+\d][\d\s-]{6,19}$/)
    .optional(),
  specialRequests: z.string().max(500).optional(),
});

router.post('/bookings', idempotent, async (req, res) => {
  res.status(201).json(await engine.createReservation(req, guest.parse(req.body)));
});

router.get('/bookings', async (req, res) => {
  const q = z
    .object({
      status: z.enum(['PENDING_PAYMENT', 'CONFIRMED', 'CANCELLED', 'EXPIRED', 'PAYMENT_FAILED']).optional(),
    })
    .parse(req.query);
  res.json(
    await prisma.reservation.findMany({
      where: { userId: req.user!.id, ...(q.status ? { status: q.status } : {}) },
      include: {
        property: { select: { name: true, slug: true, city: true, images: true } },
        roomType: { select: { name: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    }),
  );
});

async function loadOwnedOrStaff(id: string, user: NonNullable<Express.Request['user']>) {
  const r = await prisma.reservation.findUnique({
    where: { id },
    include: {
      property: {
        select: {
          id: true,
          name: true,
          slug: true,
          city: true,
          country: true,
          address: true,
          images: true,
          checkInTime: true,
          timezone: true,
          managerId: true,
          latitude: true,
          longitude: true,
        },
      },
      roomType: { select: { name: true, bedType: true } },
      ratePlan: { select: { name: true, mealPlan: true } },
      hold: { select: { expiresAt: true, status: true } },
      payments: {
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          status: true,
          amount: true,
          currency: true,
          failureReason: true,
          createdAt: true,
        },
      },
      refunds: {
        select: {
          id: true,
          status: true,
          amount: true,
          cancellationFee: true,
          createdAt: true,
          attempts: true,
        },
      },
    },
  });
  if (!r) throw notFound('Reservation');
  const allowed =
    r.userId === user.id ||
    user.role === 'SUPPORT_AGENT' ||
    user.role === 'ADMIN' ||
    (user.role === 'PROPERTY_MANAGER' && r.property.managerId === user.id);
  // 404 rather than 403 so reservation ids can't be probed.
  if (!allowed) throw notFound('Reservation');
  return r;
}

router.get('/bookings/:id', async (req, res) => {
  res.json(await loadOwnedOrStaff(uuid.parse(req.params.id), req.user!));
});

router.post('/bookings/:id/pay', idempotent, async (req, res) => {
  const body = z.object({ paymentToken: z.enum(TEST_TOKENS as [string, ...string[]]) }).parse(req.body);
  const out = await engine.payReservation(req, uuid.parse(req.params.id), body.paymentToken);
  res.status(out.payment.status === 'PENDING' ? 202 : 200).json(out);
});

router.post('/bookings/:id/cancellation-quote', async (req, res) => {
  const r = await loadOwnedOrStaff(uuid.parse(req.params.id), req.user!);
  if (r.status !== 'CONFIRMED')
    return res.json({ fee: '0.00', refund: '0.00', rule: `reservation is ${r.status}` });
  const lines = (r.priceBreakdown as any).lines as { total: string }[];
  res.json(
    await pricing.cancellationFee({
      policy: r.cancellationPolicy,
      total_amount: r.totalAmount.toFixed(2),
      first_night_total: lines[0]!.total,
      check_in: fromDbDate(r.checkIn),
      check_in_time: r.property.checkInTime,
      timezone: r.property.timezone,
    }),
  );
});

router.post('/bookings/:id/cancel', async (req, res) => {
  const body = z.object({ reason: z.string().trim().min(3).max(300) }).parse(req.body);
  res.json(await engine.cancelReservation(req, uuid.parse(req.params.id), body.reason));
});

/** Itinerary as an iCalendar file (imports into Google/Apple/Outlook calendars). */
router.get('/bookings/:id/itinerary.ics', async (req, res) => {
  const r = await loadOwnedOrStaff(uuid.parse(req.params.id), req.user!);
  if (r.status !== 'CONFIRMED')
    throw new AppError(409, 'INVALID_STATE', 'Itinerary is available for confirmed bookings only');
  const d = (x: Date) => fromDbDate(x).replaceAll('-', '');
  const esc = (s: string) => s.replace(/([,;\\])/g, '\\$1').replace(/\n/g, '\\n');
  const ics = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//TripSphere//Itinerary//EN',
    'BEGIN:VEVENT',
    `UID:${r.id}@tripsphere`,
    `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`,
    `DTSTART;VALUE=DATE:${d(r.checkIn)}`,
    `DTEND;VALUE=DATE:${d(r.checkOut)}`,
    `SUMMARY:${esc(`${r.property.name} (${r.reference})`)}`,
    `LOCATION:${esc(`${r.property.address}, ${r.property.city}, ${r.property.country}`)}`,
    `DESCRIPTION:${esc(`${r.roomType.name} x${r.units}, ${r.ratePlan.name}. Check-in from ${r.property.checkInTime}.`)}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
  res
    .type('text/calendar')
    .setHeader('Content-Disposition', `attachment; filename="${r.reference}.ics"`)
    .send(ics);
});

// ---- notifications & recommendations
router.get('/notifications', async (req, res) => {
  const items = await prisma.notification.findMany({
    where: { userId: req.user!.id },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
  res.json({ items, unread: items.filter((n) => !n.readAt).length });
});

router.post('/notifications/read-all', async (req, res) => {
  const r = await prisma.notification.updateMany({
    where: { userId: req.user!.id, readAt: null },
    data: { readAt: new Date() },
  });
  res.json({ updated: r.count });
});

router.post('/notifications/:id/read', async (req, res) => {
  const r = await prisma.notification.updateMany({
    where: { id: uuid.parse(req.params.id), userId: req.user!.id },
    data: { readAt: new Date() },
  });
  if (!r.count) throw notFound('Notification');
  res.json({ updated: r.count });
});

router.get('/me/recommendations', async (req, res) => {
  res.json(await pricing.userRecommendations(req.user!.id));
});
