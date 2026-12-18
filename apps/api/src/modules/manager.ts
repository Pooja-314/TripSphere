import { Prisma } from '@prisma/client';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { prisma } from '../db.js';
import { audit } from '../lib/audit.js';
import { addDays, fromDbDate, isoDate, nightsBetween } from '../lib/dates.js';
import { conflict, forbidden, notFound } from '../lib/errors.js';
import { geocode } from '../integrations/geocoding.js';
import { pricing } from '../integrations/pricing.js';
import { authenticate, requireRole } from '../middleware/auth.js';

export const router = Router();
router.use(authenticate, requireRole('PROPERTY_MANAGER', 'ADMIN'));
const uuid = z.string().uuid();
const money = z.string().regex(/^\d{1,10}(\.\d{1,2})?$/, 'Amount like 4500.00');

/** Resource-level authorization: managers only touch their own properties; admins any. */
async function ownProperty(req: Request, propertyId: string) {
  const p = await prisma.property.findUnique({ where: { id: uuid.parse(propertyId) } });
  if (!p) throw notFound('Property');
  if (req.user!.role !== 'ADMIN' && p.managerId !== req.user!.id) throw forbidden();
  return p;
}
async function ownRoomType(req: Request, id: string) {
  const rt = await prisma.roomType.findUnique({ where: { id: uuid.parse(id) }, include: { property: true } });
  if (!rt) throw notFound('Room type');
  if (req.user!.role !== 'ADMIN' && rt.property.managerId !== req.user!.id) throw forbidden();
  return rt;
}

// Intl.supportedValuesOf omits aliases like Asia/Kolkata, so probe the formatter instead.
const validTz = (tz: string) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};
const slugify = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '')
    .slice(0, 60);
const propertyBody = z.object({
  name: z.string().trim().min(3).max(120),
  description: z.string().trim().min(10).max(4000),
  city: z.string().trim().min(2).max(80),
  country: z.string().trim().min(2).max(80),
  address: z.string().trim().min(3).max(200),
  timezone: z.string().max(64).refine(validTz, 'Unknown IANA timezone').default('Asia/Kolkata'),
  currency: z.literal('INR').default('INR'),
  starRating: z.number().int().min(1).max(5),
  amenities: z.array(z.string().trim().min(2).max(40)).max(30).default([]),
  images: z.array(z.string().url().max(500)).max(10).default([]),
  checkInTime: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .default('14:00'),
});

router.get('/properties', async (req, res) => {
  res.json(
    await prisma.property.findMany({
      where: req.user!.role === 'ADMIN' ? {} : { managerId: req.user!.id },
      include: {
        roomTypes: { include: { ratePlans: true }, orderBy: { name: 'asc' } },
        seasonalRates: { orderBy: { startDate: 'asc' } },
        _count: { select: { reservations: true } },
      },
      orderBy: { createdAt: 'desc' },
    }),
  );
});

router.post('/properties', async (req, res) => {
  const body = propertyBody.parse(req.body);
  const geo = await geocode(body.address, body.city, body.country);
  const p = await prisma.property.create({
    data: {
      ...body,
      managerId: req.user!.id,
      slug: `${slugify(body.name)}-${Math.random().toString(36).slice(2, 7)}`,
      latitude: geo?.latitude,
      longitude: geo?.longitude,
    },
  });
  await audit(prisma, req, 'property.created', 'Property', p.id, { geocoder: geo?.source ?? 'none' });
  res.status(201).json(p);
});

router.patch('/properties/:id', async (req, res) => {
  const p = await ownProperty(req, req.params.id!);
  const body = propertyBody
    .partial()
    .extend({ status: z.enum(['ACTIVE', 'INACTIVE']).optional() })
    .strict()
    .parse(req.body);
  const updated = await prisma.property.update({ where: { id: p.id }, data: body });
  await audit(prisma, req, 'property.updated', 'Property', p.id, { fields: Object.keys(body) });
  res.json(updated);
});

const roomBody = z
  .object({
    name: z.string().trim().min(2).max(80),
    description: z.string().max(1000).default(''),
    bedType: z.string().max(40).default('Queen'),
    sizeSqm: z.number().int().min(5).max(500).default(20),
    baseOccupancy: z.number().int().min(1).max(8).default(2),
    maxOccupancy: z.number().int().min(1).max(12).default(2),
    totalRooms: z.number().int().min(0).max(1000),
    amenities: z.array(z.string().max(40)).max(30).default([]),
    inventoryDays: z.number().int().min(0).max(365).default(180),
  })
  .refine((b) => b.maxOccupancy >= b.baseOccupancy, 'maxOccupancy must be >= baseOccupancy');

router.post('/properties/:id/room-types', async (req, res) => {
  const p = await ownProperty(req, req.params.id!);
  const { inventoryDays, ...body } = roomBody.parse(req.body);
  const today = new Date().toISOString().slice(0, 10);
  const rt = await prisma.$transaction(async (tx) => {
    const rt = await tx.roomType.create({ data: { ...body, propertyId: p.id } });
    await tx.roomInventory.createMany({
      data: Array.from({ length: inventoryDays }, (_, i) => ({
        roomTypeId: rt.id,
        date: new Date(addDays(today, i)),
        totalUnits: body.totalRooms,
      })),
    });
    return rt;
  });
  await audit(prisma, req, 'room_type.created', 'RoomType', rt.id, { inventoryDays });
  res.status(201).json(rt);
});

router.patch('/room-types/:id', async (req, res) => {
  const rt = await ownRoomType(req, req.params.id!);
  const body = z
    .object({
      name: z.string().trim().min(2).max(80),
      description: z.string().max(1000),
      bedType: z.string().max(40),
      sizeSqm: z.number().int().min(5).max(500),
      amenities: z.array(z.string().max(40)).max(30),
      isActive: z.boolean(),
    })
    .partial()
    .strict()
    .parse(req.body);
  const updated = await prisma.roomType.update({ where: { id: rt.id }, data: body });
  await audit(prisma, req, 'room_type.updated', 'RoomType', rt.id, { fields: Object.keys(body) });
  res.json(updated);
});

router.get('/room-types/:id/inventory', async (req, res) => {
  const rt = await ownRoomType(req, req.params.id!);
  const q = z
    .object({ from: isoDate, to: isoDate })
    .refine(
      (x) => nightsBetween(x.from, x.to) > 0 && nightsBetween(x.from, x.to) <= 120,
      'Range must be 1-120 days',
    )
    .parse(req.query);
  const rows = await prisma.roomInventory.findMany({
    where: { roomTypeId: rt.id, date: { gte: new Date(q.from), lt: new Date(q.to) } },
    orderBy: { date: 'asc' },
  });
  res.json(
    rows.map((r) => ({
      date: fromDbDate(r.date),
      totalUnits: r.totalUnits,
      heldUnits: r.heldUnits,
      bookedUnits: r.bookedUnits,
      available: r.totalUnits - r.heldUnits - r.bookedUnits,
    })),
  );
});

/** Set sellable units for a date range. Never below what is already held + booked (409 lists the dates). */
router.put('/room-types/:id/inventory', async (req, res) => {
  const rt = await ownRoomType(req, req.params.id!);
  const body = z
    .object({ from: isoDate, to: isoDate, totalUnits: z.number().int().min(0).max(1000) })
    .refine(
      (x) => nightsBetween(x.from, x.to) > 0 && nightsBetween(x.from, x.to) <= 366,
      'Range must be 1-366 days',
    )
    .parse(req.body);
  const result = await prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ date: Date; held_units: number; booked_units: number }[]>`
      SELECT date, held_units, booked_units FROM room_inventory
      WHERE room_type_id = ${rt.id}::uuid AND date >= ${body.from}::date AND date < ${body.to}::date ORDER BY date FOR UPDATE`;
    const blocked = rows
      .filter((r) => r.held_units + r.booked_units > body.totalUnits)
      .map((r) => fromDbDate(r.date));
    if (blocked.length)
      throw conflict('INVENTORY_BELOW_COMMITTED', 'Cannot reduce below held + booked units', {
        dates: blocked,
      });
    const updated = await tx.$executeRaw`
      UPDATE room_inventory SET total_units = ${body.totalUnits}, updated_at = now()
      WHERE room_type_id = ${rt.id}::uuid AND date >= ${body.from}::date AND date < ${body.to}::date`;
    const created = await tx.$executeRaw`
      INSERT INTO room_inventory (id, room_type_id, date, total_units, updated_at)
      SELECT gen_random_uuid(), ${rt.id}::uuid, d::date, ${body.totalUnits}, now()
      FROM generate_series(${body.from}::date, ${body.to}::date - 1, '1 day') d
      ON CONFLICT (room_type_id, date) DO NOTHING`;
    return { updated, created };
  });
  await audit(prisma, req, 'inventory.updated', 'RoomType', rt.id, body);
  res.json(result);
});

const ratePlanBody = z.object({
  code: z
    .string()
    .trim()
    .regex(/^[A-Z0-9_]{2,20}$/),
  name: z.string().trim().min(2).max(80),
  baseRate: money,
  extraGuestFee: money.default('0'),
  discountPercent: z
    .string()
    .regex(/^\d{1,2}(\.\d{1,2})?$|^100$/)
    .default('0'),
  mealPlan: z.enum(['ROOM_ONLY', 'BREAKFAST', 'HALF_BOARD']).default('ROOM_ONLY'),
  cancellationPolicy: z.enum(['FLEXIBLE', 'MODERATE', 'NON_REFUNDABLE']).default('FLEXIBLE'),
});
const dec = (o: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(o).map(([k, v]) => [
      k,
      ['baseRate', 'extraGuestFee', 'discountPercent'].includes(k) ? new Prisma.Decimal(v as string) : v,
    ]),
  );

router.post('/room-types/:id/rate-plans', async (req, res) => {
  const rt = await ownRoomType(req, req.params.id!);
  const rp = await prisma.ratePlan.create({
    data: { ...(dec(ratePlanBody.parse(req.body)) as any), roomTypeId: rt.id },
  });
  await audit(prisma, req, 'rate_plan.created', 'RatePlan', rp.id);
  res.status(201).json(rp);
});

router.patch('/rate-plans/:id', async (req, res) => {
  const rp = await prisma.ratePlan.findUnique({ where: { id: uuid.parse(req.params.id) } });
  if (!rp) throw notFound('Rate plan');
  await ownRoomType(req, rp.roomTypeId);
  const body = ratePlanBody
    .omit({ code: true })
    .partial()
    .extend({ isActive: z.boolean().optional() })
    .strict()
    .parse(req.body);
  const updated = await prisma.ratePlan.update({ where: { id: rp.id }, data: dec(body) });
  await audit(prisma, req, 'rate_plan.updated', 'RatePlan', rp.id, { fields: Object.keys(body) });
  res.json(updated);
});

router.post('/properties/:id/seasonal-rates', async (req, res) => {
  const p = await ownProperty(req, req.params.id!);
  const body = z
    .object({
      name: z.string().trim().min(2).max(60),
      startDate: isoDate,
      endDate: isoDate,
      multiplier: z.string().regex(/^\d(\.\d{1,3})?$/),
    })
    .refine((b) => b.endDate >= b.startDate, 'endDate must be on/after startDate')
    .refine((b) => Number(b.multiplier) > 0 && Number(b.multiplier) <= 5, 'multiplier must be in (0, 5]')
    .parse(req.body);
  const s = await prisma.seasonalRate.create({
    data: {
      propertyId: p.id,
      name: body.name,
      startDate: new Date(body.startDate),
      endDate: new Date(body.endDate),
      multiplier: new Prisma.Decimal(body.multiplier),
    },
  });
  await audit(prisma, req, 'seasonal_rate.created', 'Property', p.id, body);
  res.status(201).json(s);
});

router.delete('/seasonal-rates/:id', async (req, res) => {
  const s = await prisma.seasonalRate.findUnique({ where: { id: uuid.parse(req.params.id) } });
  if (!s) throw notFound('Seasonal rate');
  await ownProperty(req, s.propertyId);
  await prisma.seasonalRate.delete({ where: { id: s.id } });
  await audit(prisma, req, 'seasonal_rate.deleted', 'Property', s.propertyId, { id: s.id });
  res.status(204).end();
});

router.get('/properties/:id/reservations', async (req, res) => {
  const p = await ownProperty(req, req.params.id!);
  const q = z
    .object({
      status: z.enum(['PENDING_PAYMENT', 'CONFIRMED', 'CANCELLED', 'EXPIRED', 'PAYMENT_FAILED']).optional(),
    })
    .parse(req.query);
  res.json(
    await prisma.reservation.findMany({
      where: { propertyId: p.id, ...(q.status ? { status: q.status } : {}) },
      select: {
        id: true,
        reference: true,
        status: true,
        checkIn: true,
        checkOut: true,
        units: true,
        adults: true,
        children: true,
        guestName: true,
        totalAmount: true,
        currency: true,
        createdAt: true,
        roomType: { select: { name: true } },
      },
      orderBy: { checkIn: 'asc' },
      take: 200,
    }),
  );
});

router.get('/properties/:id/analytics', async (req, res) => {
  const p = await ownProperty(req, req.params.id!);
  const days = z.coerce
    .number()
    .int()
    .min(1)
    .max(365)
    .default(30)
    .parse(req.query.days ?? 30);
  res.json(await pricing.propertyAnalytics(p.id, days));
});
