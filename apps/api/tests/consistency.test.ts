/** Reservation consistency: real concurrent requests against real PostgreSQL. */
import { describe, expect, it } from 'vitest';
import { prisma } from '../src/db.js';
import { expireHolds, settlePayment } from '../src/services/reservations.js';
import { api, auth, booking, day, hold, hotel, idem, inventory, pay, user, webhook } from './helpers.js';

const sum = (rows: { heldUnits: number; bookedUnits: number }[], k: 'heldUnits' | 'bookedUnits') =>
  rows.reduce((a, r) => a + r[k], 0);
const assertInvariant = async (roomTypeId: string) => {
  for (const r of await inventory(roomTypeId)) {
    expect(r.heldUnits).toBeGreaterThanOrEqual(0);
    expect(r.bookedUnits).toBeGreaterThanOrEqual(0);
    expect(r.heldUnits + r.bookedUnits).toBeLessThanOrEqual(r.totalUnits);
  }
};

describe('concurrent inventory allocation', () => {
  it('25 simultaneous holds on 3 remaining rooms: exactly 3 win, no oversell', async () => {
    const h = await hotel({ rooms: 3 });
    const travelers = await Promise.all(Array.from({ length: 25 }, () => user()));
    const results = await Promise.all(travelers.map((t) => hold(t, h.ratePlan.id, day(10), day(13))));
    const codes = results.map((r) => r.status);
    expect(codes.filter((c) => c === 201)).toHaveLength(3);
    expect(codes.filter((c) => c === 409)).toHaveLength(22);
    const nights = (await inventory(h.roomType.id)).filter((r) => r.heldUnits > 0);
    expect(nights).toHaveLength(3);
    expect(nights.every((r) => r.heldUnits === 3)).toBe(true);
    await assertInvariant(h.roomType.id);
  });

  it('overlapping date ranges compete only on shared nights', async () => {
    const h = await hotel({ rooms: 1 });
    const [a, b, c] = await Promise.all([user(), user(), user()]);
    const [ra, rb, rc] = await Promise.all([
      hold(a, h.ratePlan.id, day(10), day(13)), // nights 10,11,12
      hold(b, h.ratePlan.id, day(12), day(14)), // overlaps night 12
      hold(c, h.ratePlan.id, day(14), day(16)), // adjacent to b: shares no night with a or b
    ]);
    expect(rc.status).toBe(201);
    expect([ra.status, rb.status].sort()).toEqual([201, 409]);
    await assertInvariant(h.roomType.id);
  });

  it('multi-unit requests never partially allocate', async () => {
    const h = await hotel({ rooms: 4 });
    const [a, b] = await Promise.all([user(), user()]);
    const [ra, rb] = await Promise.all([
      hold(a, h.ratePlan.id, day(8), day(10), 3),
      hold(b, h.ratePlan.id, day(8), day(10), 3),
    ]);
    expect([ra.status, rb.status].sort()).toEqual([201, 409]);
    const rows = (await inventory(h.roomType.id)).filter((r) => r.heldUnits > 0);
    expect(rows.map((r) => r.heldUnits)).toEqual([3, 3]);
  });

  it('the database CHECK constraint rejects oversell even from raw SQL', async () => {
    const h = await hotel({ rooms: 2 });
    await expect(
      prisma.$executeRaw`UPDATE room_inventory SET booked_units = 3 WHERE room_type_id = ${h.roomType.id}::uuid`,
    ).rejects.toThrow(/inv_no_oversell|check constraint/i);
    await expect(
      prisma.$executeRaw`UPDATE room_inventory SET held_units = -1 WHERE room_type_id = ${h.roomType.id}::uuid`,
    ).rejects.toThrow(/check constraint|inv_units_non_negative/i);
  });

  it('a stay is refused if any night has no inventory row', async () => {
    const h = await hotel({ rooms: 2 });
    const t = await user();
    const res = await hold(t, h.ratePlan.id, day(58), day(62)); // inventory exists only for 60 days
    expect(res.status).toBe(409);
    await assertInvariant(h.roomType.id);
  });
});

describe('idempotency and duplicate protection', () => {
  it('concurrent duplicate hold requests with one key execute once', async () => {
    const h = await hotel({ rooms: 5 });
    const t = await user();
    const key = idem();
    const body = { ratePlanId: h.ratePlan.id, checkIn: day(5), checkOut: day(6), adults: 1, units: 1 };
    const rs = await Promise.all(
      Array.from({ length: 5 }, () =>
        api().post('/api/holds').set(auth(t)).set('Idempotency-Key', key).send(body),
      ),
    );
    expect(rs.filter((r) => r.status === 201).length).toBeGreaterThanOrEqual(1);
    expect(rs.every((r) => [201, 409].includes(r.status))).toBe(true);
    expect(await prisma.inventoryHold.count({ where: { userId: t.id } })).toBe(1);
    const replay = await api()
      .post('/api/holds')
      .set(auth(t))
      .set('Idempotency-Key', key)
      .send(body)
      .expect(201);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    await api()
      .post('/api/holds')
      .set(auth(t))
      .set('Idempotency-Key', key)
      .send({ ...body, units: 2, adults: 2 })
      .expect(422);
  });

  it('one hold can back only one reservation', async () => {
    const h = await hotel();
    const t = await user();
    const hr = await hold(t, h.ratePlan.id);
    const mk = () =>
      api()
        .post('/api/bookings')
        .set(auth(t))
        .set('Idempotency-Key', idem())
        .send({ holdId: hr.body.id, guestName: 'A Guest', guestEmail: t.email });
    const rs = await Promise.all([mk(), mk(), mk()]);
    expect(rs.map((r) => r.status).sort()).toEqual([201, 409, 409]);
  });

  it('duplicate and concurrent webhooks are applied once', async () => {
    const h = await hotel({ rooms: 2 });
    const t = await user();
    const b = await booking(t, h.ratePlan.id);
    await pay(t, b.id).expect(200);
    const payment = await prisma.payment.findFirstOrThrow({ where: { reservationId: b.id } });
    const event = {
      id: `evt_dup_${b.id}`,
      type: 'charge.succeeded',
      data: { id: payment.providerRef, metadata: { paymentId: payment.id } },
    };
    const rs = await Promise.all(Array.from({ length: 5 }, () => webhook(event)));
    expect(rs.every((r) => r.status === 200)).toBe(true);
    expect(rs.filter((r) => r.body.duplicate === false)).toHaveLength(1);
    expect(sum(await inventory(h.roomType.id), 'bookedUnits')).toBe(2); // 2 nights x 1 room, not more
    expect(await prisma.webhookEvent.count({ where: { eventId: event.id } })).toBe(1);
  });

  it('a second successful charge on a confirmed booking is refunded, never kept', async () => {
    const h = await hotel();
    const t = await user();
    const b = await booking(t, h.ratePlan.id);
    await pay(t, b.id).expect(200);
    // Simulate a rogue second payment row reaching the provider (e.g. client bug bypassing the API).
    const p2 = await prisma.payment.create({
      data: { reservationId: b.id, provider: 'sandbox', amount: b.totalAmount, currency: 'INR' },
    });
    const { paymentProvider } = await import('../src/integrations/payments.js');
    await paymentProvider.createCharge({
      amount: b.totalAmount,
      currency: 'INR',
      token: 'tok_success',
      idempotencyKey: p2.id,
      metadata: { paymentId: p2.id },
    });
    const settled = await settlePayment(p2.id);
    expect(settled?.status).toBe('FAILED');
    expect(settled?.failureReason).toBe('duplicate_charge_refunded');
    const charge = await paymentProvider.findChargeByIdempotencyKey(p2.id);
    expect(charge?.refundedAmount).toBe(b.totalAmount);
  });
});

describe('hold expiry', () => {
  it('expired holds release inventory and expire unpaid reservations', async () => {
    const h = await hotel({ rooms: 1 });
    const t = await user();
    const b = await booking(t, h.ratePlan.id);
    expect(sum(await inventory(h.roomType.id), 'heldUnits')).toBe(2);
    await prisma.inventoryHold.update({
      where: { id: b.holdId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect(await expireHolds()).toBeGreaterThanOrEqual(1);
    expect(sum(await inventory(h.roomType.id), 'heldUnits')).toBe(0);
    expect((await prisma.reservation.findUniqueOrThrow({ where: { id: b.id } })).status).toBe('EXPIRED');
    await pay(t, b.id).expect(409); // cannot pay an expired reservation
    const again = await user();
    expect((await hold(again, h.ratePlan.id)).status).toBe(201); // room is sellable again
  });

  it('concurrent sweepers expire each hold exactly once', async () => {
    const h = await hotel({ rooms: 3 });
    const ts = await Promise.all([user(), user(), user()]);
    for (const t of ts) await hold(t, h.ratePlan.id);
    await prisma.inventoryHold.updateMany({
      where: { roomTypeId: h.roomType.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const counts = await Promise.all([expireHolds(), expireHolds(), expireHolds()]);
    expect(counts.reduce((a, b) => a + b, 0)).toBe(3);
    expect(sum(await inventory(h.roomType.id), 'heldUnits')).toBe(0);
    await assertInvariant(h.roomType.id);
  });

  it('payment racing hold expiry: room is either booked or released, never both', async () => {
    for (let i = 0; i < 5; i++) {
      const h = await hotel({ rooms: 1 });
      const t = await user();
      const b = await booking(t, h.ratePlan.id);
      const payment = await prisma.payment.create({
        data: { reservationId: b.id, provider: 'sandbox', amount: b.totalAmount, currency: 'INR' },
      });
      const { paymentProvider } = await import('../src/integrations/payments.js');
      await paymentProvider.createCharge({
        amount: b.totalAmount,
        currency: 'INR',
        token: 'tok_success',
        idempotencyKey: payment.id,
        metadata: { paymentId: payment.id },
      });
      await prisma.inventoryHold.update({
        where: { id: b.holdId },
        data: { expiresAt: new Date(Date.now() - 1) },
      });
      await Promise.all([settlePayment(payment.id), expireHolds()]);
      const r = await prisma.reservation.findUniqueOrThrow({ where: { id: b.id } });
      const inv = await inventory(h.roomType.id);
      expect(sum(inv, 'heldUnits')).toBe(0);
      // Either confirmed (booked) or expired with a full refund, and inventory agrees.
      if (r.status === 'CONFIRMED') expect(sum(inv, 'bookedUnits')).toBe(2);
      else {
        expect(r.status).toBe('EXPIRED');
        expect(sum(inv, 'bookedUnits')).toBe(0);
      }
      await assertInvariant(h.roomType.id);
    }
  });

  it('late payment after expiry books if rooms are still free', async () => {
    const h = await hotel({ rooms: 2 });
    const t = await user();
    const b = await booking(t, h.ratePlan.id);
    const payment = await prisma.payment.create({
      data: { reservationId: b.id, provider: 'sandbox', amount: b.totalAmount, currency: 'INR' },
    });
    const { paymentProvider } = await import('../src/integrations/payments.js');
    await paymentProvider.createCharge({
      amount: b.totalAmount,
      currency: 'INR',
      token: 'tok_success',
      idempotencyKey: payment.id,
      metadata: { paymentId: payment.id },
    });
    await prisma.inventoryHold.update({
      where: { id: b.holdId },
      data: { expiresAt: new Date(Date.now() - 1) },
    });
    await expireHolds();
    await settlePayment(payment.id);
    expect((await prisma.reservation.findUniqueOrThrow({ where: { id: b.id } })).status).toBe('CONFIRMED');
    expect(sum(await inventory(h.roomType.id), 'bookedUnits')).toBe(2);
  });

  it('late payment after expiry is fully refunded when the room was resold', async () => {
    const h = await hotel({ rooms: 1 });
    const [t, other] = await Promise.all([user(), user()]);
    const b = await booking(t, h.ratePlan.id);
    const payment = await prisma.payment.create({
      data: { reservationId: b.id, provider: 'sandbox', amount: b.totalAmount, currency: 'INR' },
    });
    const { paymentProvider } = await import('../src/integrations/payments.js');
    await paymentProvider.createCharge({
      amount: b.totalAmount,
      currency: 'INR',
      token: 'tok_success',
      idempotencyKey: payment.id,
      metadata: { paymentId: payment.id },
    });
    await prisma.inventoryHold.update({
      where: { id: b.holdId },
      data: { expiresAt: new Date(Date.now() - 1) },
    });
    await expireHolds();
    const b2 = await booking(other, h.ratePlan.id);
    await pay(other, b2.id).expect(200);
    await settlePayment(payment.id);
    const r = await prisma.reservation.findUniqueOrThrow({
      where: { id: b.id },
      include: { refunds: true, payments: true },
    });
    expect(r.status).toBe('EXPIRED');
    expect(r.refunds[0]?.status).toBe('SUCCEEDED');
    expect(r.refunds[0]?.amount.toFixed(2)).toBe(b.totalAmount);
    expect(r.payments[0]?.status).toBe('REFUNDED');
    expect(sum(await inventory(h.roomType.id), 'bookedUnits')).toBe(2); // only the second guest's booking
  });
});

describe('payment failure and cancellation', () => {
  it('declined payments never confirm; exhausting attempts releases the room', async () => {
    const h = await hotel({ rooms: 1 });
    const t = await user();
    const b = await booking(t, h.ratePlan.id);
    for (let i = 0; i < 2; i++) {
      const r = await pay(t, b.id, 'tok_declined').expect(200);
      expect(r.body.reservation.status).toBe('PENDING_PAYMENT');
    }
    const last = await pay(t, b.id, 'tok_insufficient_funds').expect(200);
    expect(last.body.payment.status).toBe('FAILED');
    expect(last.body.reservation.status).toBe('PAYMENT_FAILED');
    expect(sum(await inventory(h.roomType.id), 'heldUnits')).toBe(0);
    expect(sum(await inventory(h.roomType.id), 'bookedUnits')).toBe(0);
    await pay(t, b.id).expect(409);
  });

  it('a payment amount mismatch is rejected and refunded', async () => {
    const h = await hotel();
    const t = await user();
    const b = await booking(t, h.ratePlan.id);
    const p = await prisma.payment.create({
      data: { reservationId: b.id, provider: 'sandbox', amount: b.totalAmount, currency: 'INR' },
    });
    const { paymentProvider } = await import('../src/integrations/payments.js');
    await paymentProvider.createCharge({
      amount: '1.00',
      currency: 'INR',
      token: 'tok_success',
      idempotencyKey: p.id,
      metadata: { paymentId: p.id },
    });
    expect((await settlePayment(p.id))?.failureReason).toBe('amount_mismatch');
    expect((await prisma.reservation.findUniqueOrThrow({ where: { id: b.id } })).status).toBe(
      'PENDING_PAYMENT',
    );
  });

  it('concurrent cancellations restore inventory exactly once', async () => {
    const h = await hotel({ rooms: 2 });
    const t = await user();
    const b = await booking(t, h.ratePlan.id, day(20), day(22));
    await pay(t, b.id).expect(200);
    expect(sum(await inventory(h.roomType.id), 'bookedUnits')).toBe(2);
    const rs = await Promise.all(
      Array.from({ length: 4 }, () =>
        api().post(`/api/bookings/${b.id}/cancel`).set(auth(t)).send({ reason: 'double click' }),
      ),
    );
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
    expect(sum(await inventory(h.roomType.id), 'bookedUnits')).toBe(0);
    expect(await prisma.refund.count({ where: { reservationId: b.id } })).toBe(1);
    await assertInvariant(h.roomType.id);
  });
});

describe('concurrent payment requests for one reservation', () => {
  const settledCharges = async (reservationId: string) => {
    const payments = await prisma.payment.findMany({ where: { reservationId } });
    const charges = await prisma.sandboxCharge.findMany({
      where: { idempotencyKey: { in: payments.map((p) => p.id) } },
    });
    return { payments, charges };
  };

  it('10 simultaneous requests with different idempotency keys charge exactly once', async () => {
    const h = await hotel({ rooms: 1 });
    const t = await user();
    const b = await booking(t, h.ratePlan.id);
    const rs = await Promise.all(Array.from({ length: 10 }, () => pay(t, b.id)));

    const { payments, charges } = await settledCharges(b.id);
    expect(charges).toHaveLength(1); // the provider was asked once: nothing to refund later
    expect(payments.map((p) => p.status)).toEqual(['SUCCEEDED']);
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
    for (const r of rs.filter((r) => r.status !== 200)) {
      expect(r.status).toBe(409);
      expect(['PAYMENT_IN_PROGRESS', 'INVALID_STATE']).toContain(r.body.error.code);
    }
    const r = await prisma.reservation.findUniqueOrThrow({ where: { id: b.id } });
    expect(r.status).toBe('CONFIRMED');
    expect(sum(await inventory(h.roomType.id), 'bookedUnits')).toBe(2);
    await assertInvariant(h.roomType.id);
  });

  it('a declined payment can be retried, and concurrent retries still charge once', async () => {
    const h = await hotel({ rooms: 1 });
    const t = await user();
    const b = await booking(t, h.ratePlan.id);
    await pay(t, b.id, 'tok_declined');
    await Promise.all(Array.from({ length: 5 }, () => pay(t, b.id)));
    const { payments, charges } = await settledCharges(b.id);
    expect(payments.map((p) => p.status).sort()).toEqual(['FAILED', 'SUCCEEDED']);
    expect(charges.filter((c) => c.status === 'succeeded')).toHaveLength(1);
  });

  it('a retry after a lost provider response does not charge again', async () => {
    const h = await hotel({ rooms: 1 });
    const t = await user();
    const b = await booking(t, h.ratePlan.id);
    await pay(t, b.id, 'tok_timeout');
    const retry = await pay(t, b.id);
    expect(retry.status).toBe(409);
    expect(retry.body.error.code).toBe('PAYMENT_IN_PROGRESS');
    const { payments, charges } = await settledCharges(b.id);
    expect(charges).toHaveLength(1);
    await settlePayment(payments[0]!.id); // what the webhook or the reconciler does
    expect((await prisma.reservation.findUniqueOrThrow({ where: { id: b.id } })).status).toBe('CONFIRMED');
  });

  it('the database itself refuses a second pending payment', async () => {
    const h = await hotel({ rooms: 1 });
    const t = await user();
    const b = await booking(t, h.ratePlan.id);
    const row = { reservationId: b.id, provider: 'sandbox', amount: b.totalAmount, currency: 'INR' };
    await prisma.payment.create({ data: row });
    await expect(prisma.payment.create({ data: row })).rejects.toMatchObject({ code: 'P2002' });
  });
});

describe('last room', () => {
  it('8 users racing for the last room: one hold, one confirmed booking, no oversell', async () => {
    const h = await hotel({ rooms: 1 });
    const users = await Promise.all(Array.from({ length: 8 }, () => user()));
    const rs = await Promise.all(users.map((u) => hold(u, h.ratePlan.id)));
    const winners = rs.filter((r) => r.status === 201);
    expect(winners).toHaveLength(1);
    for (const r of rs.filter((r) => r.status !== 201)) {
      expect(r.status).toBe(409);
      expect(['SOLD_OUT', 'NOT_AVAILABLE']).toContain(r.body.error.code);
    }
    expect(await prisma.inventoryHold.count({ where: { roomTypeId: h.roomType.id } })).toBe(1);
    await assertInvariant(h.roomType.id);
  });
});
