/**
 * Reservation consistency engine.
 *
 * Invariant: for every room_inventory row, 0 <= held_units + booked_units <= total_units.
 * Guaranteed by (1) row locks taken in a fixed order (date ASC) inside a PostgreSQL transaction,
 * (2) re-checking free capacity under the lock, and (3) a CHECK constraint as the final backstop.
 * Redis is never used for locking.
 *
 * Lock order everywhere: payment -> reservation -> hold -> inventory rows (date ASC).
 */
import { randomBytes } from 'node:crypto';
import { Prisma, type Reservation } from '@prisma/client';
import type { Request } from 'express';
import { config } from '../config.js';
import { prisma, type Tx } from '../db.js';
import { audit } from '../lib/audit.js';
import { fromDbDate, nightsBetween, toDbDate } from '../lib/dates.js';
import { AppError, conflict, forbidden, notFound } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import {
  paymentProvider,
  ProviderTimeout,
  verifyWebhookSignature,
  type Charge,
} from '../integrations/payments.js';
import { pricing, type Quote } from '../integrations/pricing.js';
import { sendEmail } from '../integrations/email.js';
import { enqueue } from '../queues.js';

type Ctx = Pick<Request, 'id' | 'user'>;
type Email = { to: string; subject: string; text: string };

const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);

// ---------------------------------------------------------------- inventory primitives

/** Lock the stay's inventory rows in date order and verify every night exists. */
async function lockNights(tx: Tx, roomTypeId: string, checkIn: Date, checkOut: Date) {
  const ci = fromDbDate(checkIn);
  const co = fromDbDate(checkOut);
  const rows = await tx.$queryRaw<
    { date: Date; total_units: number; held_units: number; booked_units: number }[]
  >`
    SELECT date, total_units, held_units, booked_units FROM room_inventory
    WHERE room_type_id = ${roomTypeId}::uuid AND date >= ${ci}::date AND date < ${co}::date
    ORDER BY date FOR UPDATE`;
  if (rows.length !== nightsBetween(ci, co))
    throw conflict('NOT_AVAILABLE', 'Room is not sellable for every night of this stay');
  return rows;
}

/** Atomically shift units between free/held/booked for every night of a stay. */
async function adjustNights(
  tx: Tx,
  roomTypeId: string,
  checkIn: Date,
  checkOut: Date,
  dHeld: number,
  dBooked: number,
) {
  const ci = fromDbDate(checkIn);
  const co = fromDbDate(checkOut);
  const n = await tx.$executeRaw`
    UPDATE room_inventory SET held_units = held_units + ${dHeld}, booked_units = booked_units + ${dBooked}, updated_at = now()
    WHERE room_type_id = ${roomTypeId}::uuid AND date >= ${ci}::date AND date < ${co}::date
      AND held_units + ${dHeld} >= 0 AND booked_units + ${dBooked} >= 0
      AND held_units + booked_units + ${dHeld} + ${dBooked} <= total_units`;
  if (n !== nightsBetween(ci, co)) throw conflict('SOLD_OUT', 'Not enough rooms left for these dates');
}

// ---------------------------------------------------------------- holds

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

// ---------------------------------------------------------------- reservations

const reference = () => `TS-${randomBytes(5).toString('hex').toUpperCase()}`;

export async function createReservation(
  ctx: Ctx,
  input: {
    holdId: string;
    guestName: string;
    guestEmail: string;
    guestPhone?: string;
    specialRequests?: string;
  },
) {
  return prisma.$transaction(async (tx) => {
    const [h] = await tx.$queryRaw<
      { id: string }[]
    >`SELECT id FROM inventory_holds WHERE id = ${input.holdId}::uuid FOR UPDATE`;
    if (!h) throw notFound('Hold');
    const hold = await tx.inventoryHold.findUniqueOrThrow({
      where: { id: input.holdId },
      include: { reservation: true, ratePlan: true },
    });
    if (hold.userId !== ctx.user!.id) throw forbidden();
    if (hold.reservation)
      throw conflict('HOLD_ALREADY_USED', 'A reservation already exists for this hold', {
        reservationId: hold.reservation.id,
      });
    if (hold.status !== 'ACTIVE' || hold.expiresAt <= new Date())
      throw conflict('HOLD_EXPIRED', 'Hold has expired; search again');
    const q = hold.quote as unknown as Quote & { currency: string; property_id: string };
    const r = await tx.reservation.create({
      data: {
        reference: reference(),
        userId: hold.userId,
        propertyId: q.property_id,
        roomTypeId: hold.roomTypeId,
        ratePlanId: hold.ratePlanId,
        holdId: hold.id,
        checkIn: hold.checkIn,
        checkOut: hold.checkOut,
        units: hold.units,
        adults: hold.adults,
        children: hold.children,
        currency: q.currency,
        subtotal: D(q.subtotal),
        discountTotal: D(q.discount_total),
        taxTotal: D(q.tax_total),
        totalAmount: D(q.total),
        priceBreakdown: q as object,
        cancellationPolicy: hold.ratePlan.cancellationPolicy,
        guestName: input.guestName,
        guestEmail: input.guestEmail,
        guestPhone: input.guestPhone,
        specialRequests: input.specialRequests,
      },
    });
    await audit(tx, ctx, 'reservation.created', 'Reservation', r.id, { reference: r.reference });
    return r;
  });
}

// ---------------------------------------------------------------- payments

export async function payReservation(ctx: Ctx, reservationId: string, token: string) {
  const r = await prisma.reservation.findUnique({ where: { id: reservationId }, include: { hold: true } });
  if (!r) throw notFound('Reservation');
  if (r.userId !== ctx.user!.id) throw forbidden();
  if (r.status !== 'PENDING_PAYMENT') throw conflict('INVALID_STATE', `Reservation is ${r.status}`);
  if (r.hold.status !== 'ACTIVE' || r.hold.expiresAt <= new Date())
    throw conflict('HOLD_EXPIRED', 'Hold expired before payment');
  const inFlight = await prisma.payment.findFirst({ where: { reservationId, status: 'PENDING' } });
  if (inFlight)
    throw conflict('PAYMENT_IN_PROGRESS', 'A payment for this reservation is still being processed');

  const payment = await prisma.payment.create({
    data: { reservationId, provider: paymentProvider.name, amount: r.totalAmount, currency: r.currency },
  });
  try {
    await paymentProvider.createCharge({
      amount: r.totalAmount.toFixed(2),
      currency: r.currency,
      token,
      idempotencyKey: payment.id,
      metadata: { paymentId: payment.id, reservationId },
    });
  } catch (err) {
    if (err instanceof ProviderTimeout) {
      // Outcome unknown: keep PENDING. The signed webhook or the reconciler settles it; never guess "confirmed".
      await audit(prisma, ctx, 'payment.timeout', 'Payment', payment.id);
      return {
        payment: await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } }),
        reservation: r,
      };
    }
    await prisma.payment.update({
      where: { id: payment.id },
      data: { status: 'FAILED', failureReason: String((err as Error).message) },
    });
    throw err;
  }
  await settlePayment(payment.id, ctx);
  return {
    payment: await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } }),
    reservation: await prisma.reservation.findUniqueOrThrow({ where: { id: reservationId } }),
  };
}

/**
 * Apply a provider outcome to a payment. Always re-reads the charge from the provider (verification);
 * idempotent: a payment that is no longer PENDING is left untouched, so duplicate webhooks are no-ops.
 */
export async function settlePayment(paymentId: string, ctx: Ctx | null = null) {
  const pre = await prisma.payment.findUnique({ where: { id: paymentId } });
  if (!pre || pre.status !== 'PENDING') return pre;
  const charge = pre.providerRef
    ? await paymentProvider.getCharge(pre.providerRef)
    : await paymentProvider.findChargeByIdempotencyKey(paymentId);
  if (!charge) return pre; // provider has no record yet; reconciler will retry

  const emails: Email[] = [];
  const refundCharge: { chargeId: string; amount: string; key: string }[] = [];
  const result = await prisma.$transaction(async (tx) => {
    const [p] = await tx.$queryRaw<
      { status: string }[]
    >`SELECT status FROM payments WHERE id = ${paymentId}::uuid FOR UPDATE`;
    if (p?.status !== 'PENDING') return null;
    await tx.$queryRaw`SELECT id FROM reservations WHERE id = ${pre.reservationId}::uuid FOR UPDATE`;
    const r = await tx.reservation.findUniqueOrThrow({ where: { id: pre.reservationId } });
    await tx.$queryRaw`SELECT id FROM inventory_holds WHERE id = ${r.holdId}::uuid FOR UPDATE`;
    const hold = await tx.inventoryHold.findUniqueOrThrow({ where: { id: r.holdId } });

    if (charge.status === 'failed') {
      await tx.payment.update({
        where: { id: paymentId },
        data: { status: 'FAILED', providerRef: charge.id, failureReason: charge.failureCode },
      });
      const attempts = r.failedPaymentCount + 1;
      const exhausted = attempts >= config.MAX_PAYMENT_ATTEMPTS && r.status === 'PENDING_PAYMENT';
      await tx.reservation.update({
        where: { id: r.id },
        data: { failedPaymentCount: attempts, ...(exhausted ? { status: 'PAYMENT_FAILED' } : {}) },
      });
      if (exhausted && hold.status === 'ACTIVE') {
        await tx.inventoryHold.update({ where: { id: hold.id }, data: { status: 'RELEASED' } });
        await adjustNights(tx, hold.roomTypeId, hold.checkIn, hold.checkOut, -hold.units, 0);
      }
      await notify(
        tx,
        emails,
        r.userId,
        r.guestEmail,
        'PAYMENT_FAILED',
        `Payment failed for ${r.reference}`,
        exhausted
          ? 'Payment failed too many times; the reservation was released.'
          : `Payment was declined (${charge.failureCode}). You can retry before your hold expires.`,
      );
      await audit(tx, ctx, 'payment.failed', 'Payment', paymentId, { reason: charge.failureCode, attempts });
      return 'failed';
    }

    // Succeeded: verify amount and currency against our own record, never the client's.
    if (charge.amount !== r.totalAmount.toFixed(2) || charge.currency !== r.currency) {
      await tx.payment.update({
        where: { id: paymentId },
        data: { status: 'FAILED', providerRef: charge.id, failureReason: 'amount_mismatch' },
      });
      refundCharge.push({ chargeId: charge.id, amount: charge.amount, key: `mismatch-${paymentId}` });
      await audit(tx, ctx, 'payment.amount_mismatch', 'Payment', paymentId, {
        expected: r.totalAmount.toFixed(2),
        got: charge.amount,
      });
      return 'mismatch';
    }

    if (r.status === 'PENDING_PAYMENT' || r.status === 'EXPIRED') {
      let allocated = false;
      if (hold.status === 'ACTIVE') {
        await lockNights(tx, hold.roomTypeId, hold.checkIn, hold.checkOut);
        await adjustNights(tx, hold.roomTypeId, hold.checkIn, hold.checkOut, -hold.units, hold.units);
        allocated = true;
      } else if (hold.status === 'EXPIRED') {
        // Late payment after hold expiry: book only if rooms are still free, else refund in full.
        const rows = await lockNights(tx, hold.roomTypeId, hold.checkIn, hold.checkOut).catch(() => []);
        if (rows.length && rows.every((x) => x.total_units - x.held_units - x.booked_units >= hold.units)) {
          await adjustNights(tx, hold.roomTypeId, hold.checkIn, hold.checkOut, 0, hold.units);
          allocated = true;
        }
      }
      if (allocated) {
        await tx.inventoryHold.update({ where: { id: hold.id }, data: { status: 'CONVERTED' } });
        await tx.payment.update({
          where: { id: paymentId },
          data: { status: 'SUCCEEDED', providerRef: charge.id },
        });
        await tx.reservation.update({
          where: { id: r.id },
          data: { status: 'CONFIRMED', confirmedAt: new Date() },
        });
        await notify(
          tx,
          emails,
          r.userId,
          r.guestEmail,
          'BOOKING_CONFIRMED',
          `Booking confirmed: ${r.reference}`,
          `Your stay from ${fromDbDate(r.checkIn)} to ${fromDbDate(r.checkOut)} is confirmed. Total ${r.currency} ${r.totalAmount.toFixed(2)}.`,
        );
        await audit(tx, ctx, 'reservation.confirmed', 'Reservation', r.id, { paymentId });
        return 'confirmed';
      }
      await tx.payment.update({
        where: { id: paymentId },
        data: { status: 'SUCCEEDED', providerRef: charge.id },
      });
      if (r.status !== 'EXPIRED')
        await tx.reservation.update({ where: { id: r.id }, data: { status: 'EXPIRED' } });
      const refund = await tx.refund.create({
        data: {
          paymentId,
          reservationId: r.id,
          amount: r.totalAmount,
          reason: 'Payment received after hold expired and rooms were sold',
        },
      });
      await audit(tx, ctx, 'payment.late_refunded', 'Payment', paymentId, { refundId: refund.id });
      return { refundId: refund.id };
    }

    // Reservation already confirmed/cancelled/failed: this is a duplicate charge. Never keep the money.
    await tx.payment.update({
      where: { id: paymentId },
      data: { status: 'FAILED', providerRef: charge.id, failureReason: 'duplicate_charge_refunded' },
    });
    refundCharge.push({ chargeId: charge.id, amount: charge.amount, key: `dup-${paymentId}` });
    await audit(tx, ctx, 'payment.duplicate_refunded', 'Payment', paymentId, { reservationStatus: r.status });
    return 'duplicate';
  });

  for (const rc of refundCharge) {
    await paymentProvider
      .refund(rc.chargeId, rc.amount, rc.key)
      .catch((err) => logger.error({ err, ...rc }, 'auto-refund failed; needs support action'));
  }
  if (result && typeof result === 'object') await processRefund(result.refundId);
  await flushEmails(emails);
  return prisma.payment.findUnique({ where: { id: paymentId } });
}

export async function handlePaymentWebhook(rawBody: string, signature: string | undefined) {
  if (!verifyWebhookSignature(rawBody, signature))
    throw new AppError(401, 'BAD_SIGNATURE', 'Invalid webhook signature');
  const event = JSON.parse(rawBody) as { id: string; type: string; data: Charge };
  try {
    await prisma.webhookEvent.create({
      data: { provider: paymentProvider.name, eventId: event.id, type: event.type, payload: event as object },
    });
  } catch (e: any) {
    if (e?.code === 'P2002') return { received: true, duplicate: true };
    throw e;
  }
  const paymentId = event.data?.metadata?.paymentId;
  const payment = paymentId ? await prisma.payment.findUnique({ where: { id: paymentId } }) : null;
  if (payment) {
    if (!payment.providerRef)
      await prisma.payment.updateMany({
        where: { id: payment.id, providerRef: null },
        data: { providerRef: event.data.id },
      });
    await settlePayment(payment.id);
  }
  await prisma.webhookEvent.update({
    where: { provider_eventId: { provider: paymentProvider.name, eventId: event.id } },
    data: { processedAt: new Date() },
  });
  return { received: true, duplicate: false };
}

/** Settle payments stuck in PENDING (lost provider response + lost webhook). */
export async function reconcilePendingPayments(olderThanMs = 120_000) {
  const stuck = await prisma.payment.findMany({
    where: { status: 'PENDING', createdAt: { lt: new Date(Date.now() - olderThanMs) } },
    take: 100,
  });
  for (const p of stuck)
    await settlePayment(p.id).catch((err) => logger.warn({ err, paymentId: p.id }, 'reconcile failed'));
  return stuck.length;
}

// ---------------------------------------------------------------- cancellation & refunds

export async function cancelReservation(ctx: Ctx, reservationId: string, reason: string, waiveFee = false) {
  const actor = ctx.user!;
  const r = await prisma.reservation.findUnique({
    where: { id: reservationId },
    include: { property: true, payments: true },
  });
  if (!r) throw notFound('Reservation');
  const isOwner = r.userId === actor.id;
  const isPropertyManager = actor.role === 'PROPERTY_MANAGER' && r.property.managerId === actor.id;
  const isStaff = actor.role === 'SUPPORT_AGENT' || actor.role === 'ADMIN';
  if (!isOwner && !isPropertyManager && !isStaff) throw forbidden();
  if (waiveFee && !isStaff) throw forbidden('Only support or admin can waive cancellation fees');
  if (!['PENDING_PAYMENT', 'CONFIRMED'].includes(r.status))
    throw conflict('INVALID_STATE', `Reservation is ${r.status}`);
  if (fromDbDate(r.checkOut) <= new Date().toISOString().slice(0, 10))
    throw conflict('STAY_COMPLETED', 'Stay has already ended');

  let fee = { fee: '0.00', refund: r.totalAmount.toFixed(2), rule: 'unpaid' };
  if (r.status === 'CONFIRMED') {
    const lines = (r.priceBreakdown as unknown as Quote).lines;
    fee =
      isPropertyManager || waiveFee
        ? {
            fee: '0.00',
            refund: r.totalAmount.toFixed(2),
            rule: isPropertyManager ? 'property-initiated: full refund' : 'fee waived by staff',
          }
        : await pricing.cancellationFee({
            policy: r.cancellationPolicy,
            total_amount: r.totalAmount.toFixed(2),
            first_night_total: lines[0]!.total,
            check_in: fromDbDate(r.checkIn),
            check_in_time: r.property.checkInTime,
            timezone: r.property.timezone,
          });
  }

  const emails: Email[] = [];
  const out = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM reservations WHERE id = ${reservationId}::uuid FOR UPDATE`;
    const cur = await tx.reservation.findUniqueOrThrow({
      where: { id: reservationId },
      include: { hold: true },
    });
    if (cur.status !== r.status)
      throw conflict('INVALID_STATE', `Reservation changed to ${cur.status}; retry`);
    await tx.$queryRaw`SELECT id FROM inventory_holds WHERE id = ${cur.holdId}::uuid FOR UPDATE`;
    if (cur.status === 'PENDING_PAYMENT') {
      if (await tx.payment.findFirst({ where: { reservationId, status: 'PENDING' } }))
        throw conflict('PAYMENT_IN_PROGRESS', 'Payment is being processed; try again shortly');
      if (cur.hold.status === 'ACTIVE') {
        await tx.inventoryHold.update({ where: { id: cur.holdId }, data: { status: 'RELEASED' } });
        await adjustNights(tx, cur.roomTypeId, cur.checkIn, cur.checkOut, -cur.units, 0);
      }
    } else {
      await lockNights(tx, cur.roomTypeId, cur.checkIn, cur.checkOut);
      await adjustNights(tx, cur.roomTypeId, cur.checkIn, cur.checkOut, 0, -cur.units);
    }
    await tx.reservation.update({
      where: { id: reservationId },
      data: { status: 'CANCELLED', cancelledAt: new Date(), cancelReason: reason, cancelledById: actor.id },
    });
    let refundId: string | null = null;
    const paid = r.payments.find((p) => p.status === 'SUCCEEDED');
    if (paid && D(fee.refund).gt(0)) {
      const refund = await tx.refund.create({
        data: {
          paymentId: paid.id,
          reservationId,
          amount: D(fee.refund),
          cancellationFee: D(fee.fee),
          reason,
        },
      });
      refundId = refund.id;
    }
    await notify(
      tx,
      emails,
      cur.userId,
      cur.guestEmail,
      'BOOKING_CANCELLED',
      `Reservation ${cur.reference} cancelled`,
      `Cancellation fee ${cur.currency} ${fee.fee}; refund ${cur.currency} ${fee.refund} (${fee.rule}).`,
    );
    await audit(tx, ctx, 'reservation.cancelled', 'Reservation', reservationId, { reason, ...fee, waiveFee });
    return { refundId };
  });
  if (out.refundId) await processRefund(out.refundId);
  await flushEmails(emails);
  return {
    reservation: await prisma.reservation.findUniqueOrThrow({
      where: { id: reservationId },
      include: { refunds: true },
    }),
    fee,
  };
}

const MAX_REFUND_ATTEMPTS = 5;

/** Attempt a refund once. Safe to call concurrently and repeatedly (provider call is idempotent per refund id). */
export async function processRefund(refundId: string) {
  const claimed = await prisma.$transaction(async (tx) => {
    const [row] = await tx.$queryRaw<
      { status: string }[]
    >`SELECT status FROM refunds WHERE id = ${refundId}::uuid FOR UPDATE SKIP LOCKED`;
    if (row?.status !== 'PENDING') return null;
    return tx.refund.update({
      where: { id: refundId },
      data: { attempts: { increment: 1 } },
      include: { payment: true, reservation: true },
    });
  });
  if (!claimed) return null;
  try {
    const res = await paymentProvider.refund(
      claimed.payment.providerRef!,
      claimed.amount.toFixed(2),
      claimed.id,
    );
    const emails: Email[] = [];
    await prisma.$transaction(async (tx) => {
      await tx.refund.update({
        where: { id: refundId },
        data: { status: 'SUCCEEDED', providerRef: res.id, lastError: null },
      });
      const full = claimed.amount.equals(claimed.payment.amount);
      await tx.payment.update({
        where: { id: claimed.paymentId },
        data: { status: full ? 'REFUNDED' : 'PARTIALLY_REFUNDED' },
      });
      await notify(
        tx,
        emails,
        claimed.reservation.userId,
        claimed.reservation.guestEmail,
        'REFUND_SUCCEEDED',
        `Refund issued for ${claimed.reservation.reference}`,
        `${claimed.reservation.currency} ${claimed.amount.toFixed(2)} is on its way to your original payment method.`,
      );
      await audit(tx, null, 'refund.succeeded', 'Refund', refundId, { amount: claimed.amount.toFixed(2) });
    });
    await flushEmails(emails);
  } catch (err) {
    const msg = (err as Error).message;
    const dead = claimed.attempts >= MAX_REFUND_ATTEMPTS;
    await prisma.refund.update({
      where: { id: refundId },
      data: { lastError: msg, ...(dead ? { status: 'FAILED' } : {}) },
    });
    await audit(prisma, null, dead ? 'refund.failed' : 'refund.retry_scheduled', 'Refund', refundId, {
      attempt: claimed.attempts,
      error: msg,
    });
    if (dead) {
      await prisma.failedJob.create({
        data: {
          queue: 'refunds',
          jobName: 'process-refund',
          payload: { refundId },
          error: msg,
          attempts: claimed.attempts,
        },
      });
    } else {
      await enqueue(
        'refunds',
        'process-refund',
        { refundId },
        { delay: 2000 * 2 ** claimed.attempts, attempts: 1 },
      );
    }
  }
  return prisma.refund.findUnique({ where: { id: refundId } });
}

export async function retryPendingRefunds() {
  const pending = await prisma.refund.findMany({
    where: { status: 'PENDING', updatedAt: { lt: new Date(Date.now() - 30_000) } },
    take: 50,
  });
  for (const r of pending) await processRefund(r.id);
  return pending.length;
}

// ---------------------------------------------------------------- notifications

async function notify(
  tx: Tx,
  emails: Email[],
  userId: string,
  email: string,
  type: string,
  title: string,
  body: string,
) {
  await tx.notification.create({ data: { userId, type, title, body } });
  emails.push({ to: email, subject: title, text: body });
}

async function flushEmails(emails: Email[]) {
  // Without Redis (degraded/zero-cost mode) send inline; delivery failure never affects the booking.
  for (const e of emails)
    if (!(await enqueue('email', 'send', e)))
      await sendEmail(e.to, e.subject, e.text).catch((err) => logger.warn({ err }, 'inline email failed'));
}

export const isTerminal = (r: Pick<Reservation, 'status'>) =>
  ['CANCELLED', 'EXPIRED', 'PAYMENT_FAILED'].includes(r.status);
