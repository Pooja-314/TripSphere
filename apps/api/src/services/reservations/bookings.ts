import { randomBytes } from 'node:crypto';
import { Prisma, type Reservation } from '@prisma/client';
import { prisma } from '../../db.js';
import type { Quote } from '../../integrations/pricing.js';
import { audit } from '../../lib/audit.js';
import { conflict, forbidden, notFound } from '../../lib/errors.js';
import type { Ctx } from './context.js';

const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);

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

export const isTerminal = (r: Pick<Reservation, 'status'>) =>
  ['CANCELLED', 'EXPIRED', 'PAYMENT_FAILED'].includes(r.status);
