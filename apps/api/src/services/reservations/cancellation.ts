import { Prisma } from '@prisma/client';
import { prisma } from '../../db.js';
import { pricing, type Quote } from '../../integrations/pricing.js';
import { audit } from '../../lib/audit.js';
import { fromDbDate } from '../../lib/dates.js';
import { conflict, forbidden, notFound } from '../../lib/errors.js';
import type { Ctx } from './context.js';
import { adjustNights, lockNights } from './inventory.js';
import { flushEmails, notify, type Email } from './notifications.js';
import { processRefund } from './refunds.js';

const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);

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
