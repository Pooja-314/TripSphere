import { config } from '../../config.js';
import { prisma } from '../../db.js';
import {
  paymentProvider,
  ProviderTimeout,
  verifyWebhookSignature,
  type Charge,
} from '../../integrations/payments.js';
import { audit } from '../../lib/audit.js';
import { fromDbDate } from '../../lib/dates.js';
import { AppError, conflict, forbidden, notFound } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import type { Ctx } from './context.js';
import { adjustNights, lockNights } from './inventory.js';
import { flushEmails, notify, type Email } from './notifications.js';
import { processRefund } from './refunds.js';

const inProgress = () =>
  conflict('PAYMENT_IN_PROGRESS', 'A payment for this reservation is still being processed');

export async function payReservation(ctx: Ctx, reservationId: string, token: string) {
  // The reservation row lock serialises concurrent requests, so exactly one of them creates the payment.
  // Lock order payment -> reservation -> hold still holds: the payment row is new and no one can wait on it.
  // The unique index payments_one_pending_per_reservation backs this up if a code path ever skips the lock.
  const { r, payment } = await prisma
    .$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM reservations WHERE id = ${reservationId}::uuid FOR UPDATE`;
      const r = await tx.reservation.findUnique({ where: { id: reservationId }, include: { hold: true } });
      if (!r) throw notFound('Reservation');
      if (r.userId !== ctx.user!.id) throw forbidden();
      if (r.status !== 'PENDING_PAYMENT') throw conflict('INVALID_STATE', `Reservation is ${r.status}`);
      if (r.hold.status !== 'ACTIVE' || r.hold.expiresAt <= new Date())
        throw conflict('HOLD_EXPIRED', 'Hold expired before payment');
      if (await tx.payment.findFirst({ where: { reservationId, status: 'PENDING' } })) throw inProgress();
      const payment = await tx.payment.create({
        data: { reservationId, provider: paymentProvider.name, amount: r.totalAmount, currency: r.currency },
      });
      return { r, payment };
    })
    .catch((err) => {
      throw err?.code === 'P2002' ? inProgress() : err;
    });
  // The provider call stays outside the transaction: no row lock is held during a network call.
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
