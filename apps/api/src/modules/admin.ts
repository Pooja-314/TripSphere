import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../db.js';
import { audit } from '../lib/audit.js';
import { addDays } from '../lib/dates.js';
import { AppError, notFound } from '../lib/errors.js';
import { fetchSupplierHotels, SUPPLIER_SANDBOX_KEY } from '../integrations/supplier.js';
import { geocode } from '../integrations/geocoding.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { Prisma, type PaymentStatus, type RefundStatus, type ReservationStatus } from '@prisma/client';

export const router = Router();
router.use(authenticate, requireRole('ADMIN'));
const uuid = z.string().uuid();
const page = z.object({
  take: z.coerce.number().int().min(1).max(200).default(50),
  skip: z.coerce.number().int().min(0).default(0),
});

router.get('/users', async (req, res) => {
  const q = page
    .extend({
      q: z.string().max(100).optional(),
      role: z.enum(['TRAVELER', 'PROPERTY_MANAGER', 'SUPPORT_AGENT', 'ADMIN']).optional(),
    })
    .parse(req.query);
  const where: Prisma.UserWhereInput = {
    ...(q.role ? { role: q.role } : {}),
    ...(q.q
      ? {
          OR: [
            { email: { contains: q.q, mode: 'insensitive' } },
            { fullName: { contains: q.q, mode: 'insensitive' } },
          ],
        }
      : {}),
  };
  const [items, total] = await Promise.all([
    prisma.user.findMany({
      where,
      select: { id: true, email: true, fullName: true, role: true, isActive: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
      take: q.take,
      skip: q.skip,
    }),
    prisma.user.count({ where }),
  ]);
  res.json({ items, total });
});

router.patch('/users/:id', async (req, res) => {
  const id = uuid.parse(req.params.id);
  const body = z
    .object({
      role: z.enum(['TRAVELER', 'PROPERTY_MANAGER', 'SUPPORT_AGENT', 'ADMIN']).optional(),
      isActive: z.boolean().optional(),
    })
    .strict()
    .parse(req.body);
  if (id === req.user!.id)
    throw new AppError(400, 'SELF_MODIFICATION', 'Admins cannot change their own role or status');
  const before = await prisma.user.findUnique({ where: { id } });
  if (!before) throw notFound('User');
  const user = await prisma.user.update({
    where: { id },
    data: body,
    select: { id: true, email: true, fullName: true, role: true, isActive: true },
  });
  if (body.isActive === false || body.role)
    await prisma.refreshToken.updateMany({
      where: { userId: id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  await audit(prisma, req, 'admin.user_updated', 'User', id, {
    from: { role: before.role, isActive: before.isActive },
    to: body,
  });
  res.json(user);
});

router.get('/properties', async (_req, res) => {
  res.json(
    await prisma.property.findMany({
      include: {
        manager: { select: { email: true, fullName: true } },
        _count: { select: { reservations: true, roomTypes: true } },
      },
      orderBy: { createdAt: 'desc' },
    }),
  );
});

router.patch('/properties/:id', async (req, res) => {
  const id = uuid.parse(req.params.id);
  const body = z.object({ status: z.enum(['ACTIVE', 'INACTIVE']) }).parse(req.body);
  const p = await prisma.property.update({ where: { id }, data: body });
  await audit(prisma, req, 'admin.property_status', 'Property', id, body);
  res.json(p);
});

const status = <T extends [string, ...string[]]>(vals: T) => page.extend({ status: z.enum(vals).optional() });

router.get('/reservations', async (req, res) => {
  const q = status(['PENDING_PAYMENT', 'CONFIRMED', 'CANCELLED', 'EXPIRED', 'PAYMENT_FAILED']).parse(
    req.query,
  );
  const where: Prisma.ReservationWhereInput = q.status ? { status: q.status as ReservationStatus } : {};
  const [items, total] = await Promise.all([
    prisma.reservation.findMany({
      where,
      include: { property: { select: { name: true } } },
      orderBy: { createdAt: 'desc' },
      take: q.take,
      skip: q.skip,
    }),
    prisma.reservation.count({ where }),
  ]);
  res.json({ items, total });
});

router.get('/payments', async (req, res) => {
  const q = status(['PENDING', 'SUCCEEDED', 'FAILED', 'REFUNDED', 'PARTIALLY_REFUNDED']).parse(req.query);
  const where: Prisma.PaymentWhereInput = q.status ? { status: q.status as PaymentStatus } : {};
  const [items, total] = await Promise.all([
    prisma.payment.findMany({
      where,
      include: { reservation: { select: { reference: true } } },
      orderBy: { createdAt: 'desc' },
      take: q.take,
      skip: q.skip,
    }),
    prisma.payment.count({ where }),
  ]);
  res.json({ items, total });
});

router.get('/refunds', async (req, res) => {
  const q = status(['PENDING', 'SUCCEEDED', 'FAILED']).parse(req.query);
  const where: Prisma.RefundWhereInput = q.status ? { status: q.status as RefundStatus } : {};
  const [items, total] = await Promise.all([
    prisma.refund.findMany({
      where,
      include: { reservation: { select: { reference: true } } },
      orderBy: { createdAt: 'desc' },
      take: q.take,
      skip: q.skip,
    }),
    prisma.refund.count({ where }),
  ]);
  res.json({ items, total });
});

router.get('/analytics', async (_req, res) => {
  const [users, properties, byStatus, payments, refunds, failedJobs, activeHolds] = await Promise.all([
    prisma.user.groupBy({ by: ['role'], _count: true }),
    prisma.property.count({ where: { status: 'ACTIVE' } }),
    prisma.reservation.groupBy({ by: ['status'], _count: true, _sum: { totalAmount: true } }),
    prisma.payment.groupBy({ by: ['status'], _count: true, _sum: { amount: true } }),
    prisma.refund.groupBy({ by: ['status'], _count: true, _sum: { amount: true } }),
    prisma.failedJob.count({ where: { resolvedAt: null } }),
    prisma.inventoryHold.count({ where: { status: 'ACTIVE' } }),
  ]);
  const revenue = byStatus.find((s) => s.status === 'CONFIRMED')?._sum.totalAmount ?? new Prisma.Decimal(0);
  res.json({
    users,
    activeProperties: properties,
    reservationsByStatus: byStatus,
    paymentsByStatus: payments,
    refundsByStatus: refunds,
    confirmedRevenue: revenue.toFixed(2),
    unresolvedFailedJobs: failedJobs,
    activeHolds,
  });
});

router.get('/audit-logs', async (req, res) => {
  const q = page
    .extend({
      entityType: z.string().max(40).optional(),
      entityId: z.string().max(60).optional(),
      action: z.string().max(60).optional(),
    })
    .parse(req.query);
  const where = {
    ...(q.entityType ? { entityType: q.entityType } : {}),
    ...(q.entityId ? { entityId: q.entityId } : {}),
    ...(q.action ? { action: { startsWith: q.action } } : {}),
  };
  const [items, total] = await Promise.all([
    prisma.auditLog.findMany({
      where,
      include: { actor: { select: { email: true, role: true } } },
      orderBy: { createdAt: 'desc' },
      take: q.take,
      skip: q.skip,
    }),
    prisma.auditLog.count({ where }),
  ]);
  res.json({ items, total });
});

router.get('/failed-jobs', async (_req, res) => {
  res.json(
    await prisma.failedJob.findMany({
      where: { resolvedAt: null },
      orderBy: { createdAt: 'desc' },
      take: 100,
    }),
  );
});

/** Import/refresh properties from the SIMULATED MockBeds supplier and assign them to a manager. */
router.post('/integrations/supplier/sync', async (req, res) => {
  const body = z
    .object({
      managerId: uuid,
      apiKey: z.string().default(SUPPLIER_SANDBOX_KEY),
      days: z.number().int().min(1).max(365).default(90),
    })
    .parse(req.body);
  const manager = await prisma.user.findUnique({ where: { id: body.managerId } });
  if (manager?.role !== 'PROPERTY_MANAGER')
    throw new AppError(400, 'INVALID_MANAGER', 'managerId must be a property manager');
  const hotels = await fetchSupplierHotels(body.apiKey);
  const today = new Date().toISOString().slice(0, 10);
  const synced: string[] = [];
  for (const h of hotels) {
    const geo = await geocode(h.address, h.city, h.country);
    await prisma.$transaction(async (tx) => {
      const { rooms, externalRef, ...data } = h;
      const p = await tx.property.upsert({
        where: { externalRef },
        update: {
          name: data.name,
          description: data.description,
          amenities: data.amenities,
          starRating: data.starRating,
        },
        create: {
          ...data,
          externalRef,
          managerId: body.managerId,
          slug: externalRef.replace(':', '-'),
          latitude: geo?.latitude,
          longitude: geo?.longitude,
          images: [],
        },
      });
      for (const r of rooms) {
        const rt = await tx.roomType.upsert({
          where: { propertyId_name: { propertyId: p.id, name: r.name } },
          update: { totalRooms: r.totalRooms, maxOccupancy: r.maxOccupancy },
          create: {
            propertyId: p.id,
            name: r.name,
            totalRooms: r.totalRooms,
            maxOccupancy: r.maxOccupancy,
            baseOccupancy: Math.min(2, r.maxOccupancy),
          },
        });
        await tx.ratePlan.upsert({
          where: { roomTypeId_code: { roomTypeId: rt.id, code: 'SUPPLIER' } },
          update: { baseRate: new Prisma.Decimal(r.baseRate) },
          create: {
            roomTypeId: rt.id,
            code: 'SUPPLIER',
            name: 'Supplier rate',
            baseRate: new Prisma.Decimal(r.baseRate),
          },
        });
        // Only add missing nights; never overwrite totals that may already carry bookings.
        await tx.roomInventory.createMany({
          data: Array.from({ length: body.days }, (_, i) => ({
            roomTypeId: rt.id,
            date: new Date(addDays(today, i)),
            totalUnits: r.totalRooms,
          })),
          skipDuplicates: true,
        });
      }
      synced.push(p.id);
    });
  }
  await audit(prisma, req, 'integration.supplier_sync', 'Integration', 'mockbeds', { count: synced.length });
  res.json({ provider: 'mockbeds (simulated)', synced: synced.length, propertyIds: synced });
});
