import { config } from '../../config.js';
import { prisma } from '../../db.js';
import { pricing } from '../../integrations/pricing.js';
import { audit } from '../../lib/audit.js';
import { toDbDate } from '../../lib/dates.js';
import { AppError, conflict, forbidden, notFound } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import type { Ctx } from './context.js';
import { adjustNights, lockNights } from './inventory.js';
import { flushEmails, notify, type Email } from './notifications.js';

export type HoldInput = {
  ratePlanId: string;
  checkIn: string;
  checkOut: string;
  adults: number;
  children: number;
  units: number;
};

export async function createHold(ctx: Ctx, input: HoldInput) {
  const userId = ctx.user!.id;
  const active = await prisma.inventoryHold.count({
    where: { userId, status: 'ACTIVE', expiresAt: { gt: new Date() } },
  });
  if (active >= config.MAX_ACTIVE_HOLDS_PER_USER)
    throw new AppError(
      429,
      'TOO_MANY_HOLDS',
      `At most ${config.MAX_ACTIVE_HOLDS_PER_USER} active holds per user`,
    );

  // Price outside the transaction (network call); availability is re-checked under row locks below.
  const q = await pricing.quote({
    rate_plan_id: input.ratePlanId,
    check_in: input.checkIn,
    check_out: input.checkOut,
    adults: input.adults,
    children: input.children,
    units: input.units,
  });
  if (!q.is_available) throw conflict('SOLD_OUT', 'Not enough rooms left for these dates');

  const checkIn = toDbDate(input.checkIn);
  const checkOut = toDbDate(input.checkOut);
  return prisma.$transaction(async (tx) => {
    const rows = await lockNights(tx, q.room_type_id, checkIn, checkOut);
    if (rows.some((r) => r.total_units - r.held_units - r.booked_units < input.units))
      throw conflict('SOLD_OUT', 'Not enough rooms left for these dates');
    await adjustNights(tx, q.room_type_id, checkIn, checkOut, input.units, 0);
    const hold = await tx.inventoryHold.create({
      data: {
        userId,
        roomTypeId: q.room_type_id,
        ratePlanId: input.ratePlanId,
        checkIn,
        checkOut,
        units: input.units,
        adults: input.adults,
        children: input.children,
        expiresAt: new Date(Date.now() + config.HOLD_TTL_SECONDS * 1000),
        quote: {
          ...q.quote,
          currency: q.currency,
          cancellation_policy: q.cancellation_policy,
          property_id: q.property_id,
        },
      },
    });
    await audit(tx, ctx, 'hold.created', 'InventoryHold', hold.id, {
      units: input.units,
      roomTypeId: q.room_type_id,
    });
    return hold;
  });
}

export async function releaseHold(ctx: Ctx, holdId: string) {
  return prisma.$transaction(async (tx) => {
    const [h] = await tx.$queryRaw<{ id: string; user_id: string; status: string }[]>`
      SELECT id, user_id, status FROM inventory_holds WHERE id = ${holdId}::uuid FOR UPDATE`;
    if (!h) throw notFound('Hold');
    if (h.user_id !== ctx.user!.id) throw forbidden();
    if (h.status !== 'ACTIVE') throw conflict('HOLD_NOT_ACTIVE', `Hold is ${h.status}`);
    const res = await tx.reservation.findUnique({ where: { holdId } });
    if (res)
      throw conflict('HOLD_IN_CHECKOUT', 'Hold belongs to a reservation; cancel the reservation instead');
    const hold = await tx.inventoryHold.update({ where: { id: holdId }, data: { status: 'RELEASED' } });
    await adjustNights(tx, hold.roomTypeId, hold.checkIn, hold.checkOut, -hold.units, 0);
    await audit(tx, ctx, 'hold.released', 'InventoryHold', holdId);
    return hold;
  });
}

/** Sweeper: expire due holds, release their units, expire unpaid reservations. Safe to run concurrently. */
export async function expireHolds(now = new Date(), limit = 200) {
  const due = await prisma.$queryRaw<{ id: string; reservation_id: string | null }[]>`
    SELECT h.id, r.id AS reservation_id FROM inventory_holds h LEFT JOIN reservations r ON r.hold_id = h.id
    WHERE h.status = 'ACTIVE' AND h.expires_at <= ${now} ORDER BY h.expires_at LIMIT ${limit}`;
  let expired = 0;
  for (const d of due) {
    try {
      const emails: Email[] = [];
      const ok = await prisma.$transaction(async (tx) => {
        if (d.reservation_id)
          await tx.$queryRaw`SELECT id FROM reservations WHERE id = ${d.reservation_id}::uuid FOR UPDATE`;
        const [h] = await tx.$queryRaw<{ status: string; expires_at: Date }[]>`
          SELECT status, expires_at FROM inventory_holds WHERE id = ${d.id}::uuid FOR UPDATE SKIP LOCKED`;
        if (!h || h.status !== 'ACTIVE' || h.expires_at > now) return false;
        const hold = await tx.inventoryHold.update({ where: { id: d.id }, data: { status: 'EXPIRED' } });
        await adjustNights(tx, hold.roomTypeId, hold.checkIn, hold.checkOut, -hold.units, 0);
        const r = await tx.reservation.findUnique({ where: { holdId: d.id } });
        if (r?.status === 'PENDING_PAYMENT') {
          await tx.reservation.update({ where: { id: r.id }, data: { status: 'EXPIRED' } });
          await notify(
            tx,
            emails,
            r.userId,
            r.guestEmail,
            'BOOKING_EXPIRED',
            `Reservation ${r.reference} expired`,
            'Your room hold expired before payment completed. No charge was made.',
          );
        }
        await audit(tx, null, 'hold.expired', 'InventoryHold', d.id, { reservationId: r?.id });
        return true;
      });
      if (ok) expired++;
      await flushEmails(emails);
    } catch (err) {
      logger.warn({ err, holdId: d.id }, 'hold expiry skipped; retried next sweep'); // e.g. deadlock victim
    }
  }
  return expired;
}
