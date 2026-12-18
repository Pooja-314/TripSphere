import { describe, expect, it } from 'vitest';
import { prisma } from '../src/db.js';
import { api, auth, booking, day, hold, hotel, idem, pay, user } from './helpers.js';

describe('booking lifecycle API', () => {
  it('search -> hold -> reserve -> pay -> confirmed -> itinerary -> notifications', async () => {
    const h = await hotel({ rooms: 3 });
    const t = await user();
    const detail = await api().get(`/api/properties/${h.property.slug}`).expect(200);
    expect(detail.body.roomTypes[0].ratePlans[0].baseRate).toBe('4000.00');
    const cal = await api()
      .get(`/api/room-types/${h.roomType.id}/calendar`)
      .query({ from: day(0), days: 7 })
      .expect(200);
    expect(cal.body[0].available).toBe(3);

    const b = await booking(t, h.ratePlan.id);
    expect(b.reference).toMatch(/^TS-[0-9A-F]{10}$/);
    const paid = await pay(t, b.id).expect(200);
    expect(paid.body.reservation.status).toBe('CONFIRMED');
    expect(paid.body.payment.amount).toBe(b.totalAmount);

    const ics = await api().get(`/api/bookings/${b.id}/itinerary.ics`).set(auth(t)).expect(200);
    expect(ics.headers['content-type']).toMatch(/text\/calendar/);
    expect(ics.text).toContain(`DTSTART;VALUE=DATE:${day(5).replaceAll('-', '')}`);

    const list = await api().get('/api/bookings').set(auth(t)).expect(200);
    expect(list.body.map((x: any) => x.id)).toContain(b.id);
    const notes = await api().get('/api/notifications').set(auth(t)).expect(200);
    expect(notes.body.items[0].type).toBe('BOOKING_CONFIRMED');
    await api().post('/api/notifications/read-all').set(auth(t)).expect(200);
    expect((await api().get('/api/notifications').set(auth(t))).body.unread).toBe(0);
  });

  it('prices are server-side: the stored total equals the FastAPI quote, not client input', async () => {
    const h = await hotel({ rate: '8000.00' });
    const t = await user();
    const b = await booking(t, h.ratePlan.id, day(5), day(6));
    // 8000 * 0.95 (low occupancy) = 7600 > 7500 -> 18% GST = 8968.00
    expect(b.totalAmount).toBe('8968.00');
  });

  it('validates inputs', async () => {
    const h = await hotel();
    const t = await user();
    const post = (body: object) =>
      api().post('/api/holds').set(auth(t)).set('Idempotency-Key', idem()).send(body);
    await post({ ratePlanId: h.ratePlan.id, checkIn: day(5), checkOut: day(5), adults: 1 }).expect(400);
    await post({ ratePlanId: h.ratePlan.id, checkIn: day(-5), checkOut: day(-3), adults: 1 }).expect(400);
    await post({ ratePlanId: h.ratePlan.id, checkIn: day(1), checkOut: day(40), adults: 1 }).expect(400);
    await post({ ratePlanId: 'not-a-uuid', checkIn: day(1), checkOut: day(2), adults: 1 }).expect(400);
    await post({ ratePlanId: h.ratePlan.id, checkIn: '2026-13-45', checkOut: day(2), adults: 1 }).expect(400);
    await post({ ratePlanId: h.ratePlan.id, checkIn: day(1), checkOut: day(2), adults: 5, units: 1 }).expect(
      422,
    ); // over capacity
    await post({
      ratePlanId: '00000000-0000-4000-8000-000000000000',
      checkIn: day(1),
      checkOut: day(2),
      adults: 1,
    }).expect(404);
    await api()
      .post('/api/holds')
      .set(auth(t))
      .send({ ratePlanId: h.ratePlan.id, checkIn: day(1), checkOut: day(2), adults: 1 })
      .expect(400); // no key
    await api()
      .post('/api/holds')
      .set(auth(t))
      .set('Idempotency-Key', idem())
      .set('content-type', 'application/json')
      .send('{bad json')
      .expect(400);
    const hr = await hold(t, h.ratePlan.id);
    await api()
      .post('/api/bookings')
      .set(auth(t))
      .set('Idempotency-Key', idem())
      .send({ holdId: hr.body.id, guestName: 'A', guestEmail: 'bad' })
      .expect(400);
    await api()
      .post(`/api/bookings/${hr.body.id}/pay`)
      .set(auth(t))
      .set('Idempotency-Key', idem())
      .send({ paymentToken: '4111111111111111' })
      .expect(400);
  });

  it('caps active holds per user to stop inventory hoarding', async () => {
    const h = await hotel({ rooms: 10 });
    const t = await user();
    for (let i = 0; i < 5; i++)
      expect((await hold(t, h.ratePlan.id, day(1 + i), day(2 + i))).status).toBe(201);
    expect((await hold(t, h.ratePlan.id, day(20), day(21))).status).toBe(429);
  });

  it('protects booking ownership (other users get 404, staff and own manager can read)', async () => {
    const h = await hotel();
    const [owner, other, support] = await Promise.all([user(), user(), user('SUPPORT_AGENT')]);
    const b = await booking(owner, h.ratePlan.id);
    await api().get(`/api/bookings/${b.id}`).set(auth(other)).expect(404);
    await pay(other, b.id).expect(403);
    await api()
      .post(`/api/bookings/${b.id}/cancel`)
      .set(auth(other))
      .send({ reason: 'not mine' })
      .expect(403);
    await api().get(`/api/holds/${b.holdId}`).set(auth(other)).expect(403);
    await api().get(`/api/bookings/${b.id}`).set(auth(support)).expect(200);
    const m = await prisma.user.findUniqueOrThrow({ where: { id: h.managerId } });
    const jwt = (await import('jsonwebtoken')).default;
    const mt = jwt.sign({ role: m.role }, process.env.JWT_ACCESS_SECRET!, { subject: m.id });
    await api().get(`/api/bookings/${b.id}`).set('Authorization', `Bearer ${mt}`).expect(200);
  });

  it('releasing a hold returns inventory; a hold in checkout cannot be released', async () => {
    const h = await hotel({ rooms: 1 });
    const t = await user();
    const hr = await hold(t, h.ratePlan.id);
    await api().delete(`/api/holds/${hr.body.id}`).set(auth(t)).expect(200);
    await api().delete(`/api/holds/${hr.body.id}`).set(auth(t)).expect(409);
    const b = await booking(t, h.ratePlan.id);
    await api().delete(`/api/holds/${b.holdId}`).set(auth(t)).expect(409);
  });
});

describe('cancellation and refunds', () => {
  it('FLEXIBLE > 24h: free cancellation, full refund, inventory restored', async () => {
    const h = await hotel({ policy: 'FLEXIBLE', rooms: 1 });
    const t = await user();
    const b = await booking(t, h.ratePlan.id, day(10), day(12));
    await pay(t, b.id).expect(200);
    const q = await api().post(`/api/bookings/${b.id}/cancellation-quote`).set(auth(t)).expect(200);
    expect(q.body.fee).toBe('0.00');
    const c = await api()
      .post(`/api/bookings/${b.id}/cancel`)
      .set(auth(t))
      .send({ reason: 'change of plans' })
      .expect(200);
    expect(c.body.reservation.status).toBe('CANCELLED');
    expect(c.body.reservation.refunds[0]).toMatchObject({
      status: 'SUCCEEDED',
      amount: b.totalAmount,
      cancellationFee: '0.00',
    });
    expect((await prisma.payment.findFirstOrThrow({ where: { reservationId: b.id } })).status).toBe(
      'REFUNDED',
    );
    expect((await hold(await user(), h.ratePlan.id, day(10), day(12))).status).toBe(201);
  });

  it('FLEXIBLE inside 24h of local check-in: first night is charged (timezone-aware)', async () => {
    const h = await hotel({ policy: 'FLEXIBLE', tz: 'Pacific/Kiritimati' }); // UTC+14: local check-in is soonest
    const t = await user();
    const b = await booking(t, h.ratePlan.id, day(1), day(3));
    await pay(t, b.id).expect(200);
    const c = await api()
      .post(`/api/bookings/${b.id}/cancel`)
      .set(auth(t))
      .send({ reason: 'late change' })
      .expect(200);
    const first = (await prisma.reservation.findUniqueOrThrow({ where: { id: b.id } })).priceBreakdown as any;
    expect(c.body.fee.fee).toBe(first.lines[0].total);
    expect(c.body.reservation.refunds[0].status).toBe('SUCCEEDED');
    expect((await prisma.payment.findFirstOrThrow({ where: { reservationId: b.id } })).status).toBe(
      'PARTIALLY_REFUNDED',
    );
  });

  it('NON_REFUNDABLE: no refund row, payment stays captured; staff can waive', async () => {
    const h = await hotel({ policy: 'NON_REFUNDABLE' });
    const [t, s] = await Promise.all([user(), user('SUPPORT_AGENT')]);
    const b = await booking(t, h.ratePlan.id, day(15), day(16));
    await pay(t, b.id).expect(200);
    const c = await api()
      .post(`/api/bookings/${b.id}/cancel`)
      .set(auth(t))
      .send({ reason: 'cannot travel' })
      .expect(200);
    expect(c.body.fee.refund).toBe('0.00');
    expect(c.body.reservation.refunds).toHaveLength(0);

    const b2 = await booking(t, h.ratePlan.id, day(15), day(16));
    await pay(t, b2.id).expect(200);
    await api()
      .post(`/api/support/bookings/${b2.id}/cancel`)
      .set(auth(t))
      .send({ reason: 'x', waiveFee: true })
      .expect(403);
    const w = await api()
      .post(`/api/support/bookings/${b2.id}/cancel`)
      .set(auth(s))
      .send({ reason: 'medical emergency', waiveFee: true })
      .expect(200);
    expect(w.body.reservation.refunds[0].amount).toBe(b2.totalAmount);
  });

  it('cancelling an unpaid reservation releases the hold without a refund', async () => {
    const h = await hotel({ rooms: 1 });
    const t = await user();
    const b = await booking(t, h.ratePlan.id);
    await api().post(`/api/bookings/${b.id}/cancel`).set(auth(t)).send({ reason: 'not now' }).expect(200);
    expect((await prisma.inventoryHold.findUniqueOrThrow({ where: { id: b.holdId } })).status).toBe(
      'RELEASED',
    );
    await api().post(`/api/bookings/${b.id}/cancel`).set(auth(t)).send({ reason: 'again' }).expect(409);
  });
});
