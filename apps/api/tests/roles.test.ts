import { describe, expect, it } from 'vitest';
import { prisma } from '../src/db.js';
import { api, auth, booking, day, hold, hotel, pay, user } from './helpers.js';

describe('property manager', () => {
  it('creates a property, room type with inventory, rate plan and season; quote reflects them', async () => {
    const m = await user('PROPERTY_MANAGER');
    const p = await api()
      .post('/api/manager/properties')
      .set(auth(m))
      .send({
        name: 'Manager Test Villa',
        description: 'A synthetic villa for tests',
        city: 'Goa',
        country: 'India',
        address: '5 Beach Lane',
        starRating: 4,
        amenities: ['wifi'],
      })
      .expect(201);
    expect(p.body.latitude).not.toBeNull(); // mock geocoder
    const rt = await api()
      .post(`/api/manager/properties/${p.body.id}/room-types`)
      .set(auth(m))
      .send({ name: 'Villa', totalRooms: 2, maxOccupancy: 4, baseOccupancy: 2, inventoryDays: 30 })
      .expect(201);
    expect(await prisma.roomInventory.count({ where: { roomTypeId: rt.body.id } })).toBe(30);
    const rp = await api()
      .post(`/api/manager/room-types/${rt.body.id}/rate-plans`)
      .set(auth(m))
      .send({ code: 'VILLA', name: 'Villa rate', baseRate: '5000.00' })
      .expect(201);
    await api()
      .post(`/api/manager/properties/${p.body.id}/seasonal-rates`)
      .set(auth(m))
      .send({ name: 'Test peak', startDate: day(3), endDate: day(3), multiplier: '2.000' })
      .expect(201);
    const t = await user();
    const b = await booking(t, rp.body.id, day(3), day(4));
    // 5000 * 2.0 * 0.95 = 9500 -> 18% GST
    expect(b.totalAmount).toBe('11210.00');
  });

  it('validates property input and timezones', async () => {
    const m = await user('PROPERTY_MANAGER');
    await api().post('/api/manager/properties').set(auth(m)).send({ name: 'X' }).expect(400);
    await api()
      .post('/api/manager/properties')
      .set(auth(m))
      .send({
        name: 'Bad TZ Hotel',
        description: 'desc desc desc',
        city: 'Goa',
        country: 'India',
        address: 'Somewhere',
        starRating: 9,
      })
      .expect(400);
    await api()
      .post('/api/manager/properties')
      .set(auth(m))
      .send({
        name: 'Bad TZ Hotel',
        description: 'desc desc desc',
        city: 'Goa',
        country: 'India',
        address: 'Somewhere',
        starRating: 3,
        timezone: 'Mars/Olympus',
      })
      .expect(400);
  });

  it('cannot reduce inventory below held + booked units', async () => {
    const h = await hotel({ rooms: 3 });
    const m = await prisma.user.findUniqueOrThrow({ where: { id: h.managerId } });
    const jwt = (await import('jsonwebtoken')).default;
    const mt = { token: jwt.sign({ role: m.role }, process.env.JWT_ACCESS_SECRET!, { subject: m.id }) };
    const t = await user();
    await hold(t, h.ratePlan.id, day(5), day(6), 2);
    const r = await api()
      .put(`/api/manager/room-types/${h.roomType.id}/inventory`)
      .set(auth(mt))
      .send({ from: day(5), to: day(6), totalUnits: 1 })
      .expect(409);
    expect(r.body.error.details.dates).toEqual([day(5)]);
    await api()
      .put(`/api/manager/room-types/${h.roomType.id}/inventory`)
      .set(auth(mt))
      .send({ from: day(5), to: day(6), totalUnits: 2 })
      .expect(200);
    const ext = await api()
      .put(`/api/manager/room-types/${h.roomType.id}/inventory`)
      .set(auth(mt))
      .send({ from: day(70), to: day(75), totalUnits: 4 })
      .expect(200);
    expect(ext.body.created).toBe(5);
    const inv = await api()
      .get(`/api/manager/room-types/${h.roomType.id}/inventory`)
      .set(auth(mt))
      .query({ from: day(5), to: day(6) })
      .expect(200);
    expect(inv.body[0]).toMatchObject({ totalUnits: 2, heldUnits: 2, available: 0 });
  });

  it('sees own reservations and analytics', async () => {
    const h = await hotel();
    const m = await prisma.user.findUniqueOrThrow({ where: { id: h.managerId } });
    const jwt = (await import('jsonwebtoken')).default;
    const mt = { token: jwt.sign({ role: m.role }, process.env.JWT_ACCESS_SECRET!, { subject: m.id }) };
    const t = await user();
    const b = await booking(t, h.ratePlan.id, day(2), day(4));
    await pay(t, b.id).expect(200);
    const rs = await api()
      .get(`/api/manager/properties/${h.property.id}/reservations`)
      .set(auth(mt))
      .expect(200);
    expect(rs.body[0].reference).toBe(b.reference);
    const an = await api()
      .get(`/api/manager/properties/${h.property.id}/analytics`)
      .set(auth(mt))
      .expect(200);
    expect(an.body.room_nights_sold).toBe(2);
    expect(an.body.confirmed_revenue).toBe(b.totalAmount);
  });
});

describe('support agent', () => {
  it('looks up, verifies, inspects audit history and assists cancellation', async () => {
    const h = await hotel();
    const [t, s] = await Promise.all([user(), user('SUPPORT_AGENT')]);
    const b = await booking(t, h.ratePlan.id, day(9), day(10));
    await pay(t, b.id).expect(200);
    const found = await api()
      .get('/api/support/bookings')
      .set(auth(s))
      .query({ reference: b.reference.toLowerCase() })
      .expect(200);
    expect(found.body).toHaveLength(1);
    await api().get('/api/support/bookings').set(auth(s)).expect(400);
    const bad = await api()
      .post(`/api/support/bookings/${b.id}/verify`)
      .set(auth(s))
      .send({ guestEmail: t.email, guestName: 'Wrong Name' })
      .expect(200);
    expect(bad.body.verified).toBe(false);
    const ok = await api()
      .post(`/api/support/bookings/${b.id}/verify`)
      .set(auth(s))
      .send({ guestEmail: t.email.toUpperCase(), guestName: t.fullName })
      .expect(200);
    expect(ok.body.verified).toBe(true);
    const detail = await api().get(`/api/support/bookings/${b.id}`).set(auth(s)).expect(200);
    const actions = detail.body.auditTrail.map((a: any) => a.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'hold.created',
        'reservation.created',
        'reservation.confirmed',
        'support.verified',
      ]),
    );
    await api()
      .post(`/api/support/bookings/${b.id}/cancel`)
      .set(auth(s))
      .send({ reason: 'guest called' })
      .expect(200);
    const refunds = await api()
      .get('/api/support/refunds')
      .set(auth(s))
      .query({ status: 'SUCCEEDED' })
      .expect(200);
    expect(refunds.body.some((r: any) => r.reservation.reference === b.reference)).toBe(true);
  });
});

describe('platform administrator', () => {
  it('manages users and roles; role change revokes sessions; cannot modify self', async () => {
    const [a, t] = await Promise.all([user('ADMIN'), user()]);
    const list = await api().get('/api/admin/users').set(auth(a)).query({ q: t.email }).expect(200);
    expect(list.body.total).toBe(1);
    await api().patch(`/api/admin/users/${t.id}`).set(auth(a)).send({ role: 'PROPERTY_MANAGER' }).expect(200);
    await api().get('/api/manager/properties').set(auth(t)).expect(200); // DB role applies immediately
    expect(await prisma.refreshToken.count({ where: { userId: t.id, revokedAt: null } })).toBe(0);
    await api().patch(`/api/admin/users/${a.id}`).set(auth(a)).send({ isActive: false }).expect(400);
    await api().patch(`/api/admin/users/${t.id}`).set(auth(a)).send({ isActive: false }).expect(200);
    await api().get('/api/auth/me').set(auth(t)).expect(401);
  });

  it('oversees properties, reservations, payments, refunds, analytics and audit logs', async () => {
    const a = await user('ADMIN');
    const h = await hotel();
    const t = await user();
    const b = await booking(t, h.ratePlan.id, day(3), day(4));
    await pay(t, b.id).expect(200);
    for (const path of ['properties', 'reservations', 'payments', 'refunds', 'failed-jobs'])
      await api().get(`/api/admin/${path}`).set(auth(a)).expect(200);
    const an = await api().get('/api/admin/analytics').set(auth(a)).expect(200);
    expect(Number(an.body.confirmedRevenue)).toBeGreaterThan(0);
    const logs = await api().get('/api/admin/audit-logs').set(auth(a)).query({ entityId: b.id }).expect(200);
    expect(logs.body.items.map((l: any) => l.action)).toContain('reservation.confirmed');
    await api()
      .patch(`/api/admin/properties/${h.property.id}`)
      .set(auth(a))
      .send({ status: 'INACTIVE' })
      .expect(200);
    await api().get(`/api/properties/${h.property.slug}`).expect(404);
  });

  it('syncs the simulated supplier feed idempotently and rejects bad credentials', async () => {
    const [a, m] = await Promise.all([user('ADMIN'), user('PROPERTY_MANAGER')]);
    const r1 = await api()
      .post('/api/admin/integrations/supplier/sync')
      .set(auth(a))
      .send({ managerId: m.id, days: 10 })
      .expect(200);
    expect(r1.body.synced).toBe(2);
    await api()
      .post('/api/admin/integrations/supplier/sync')
      .set(auth(a))
      .send({ managerId: m.id, days: 10 })
      .expect(200);
    expect(await prisma.property.count({ where: { externalRef: { startsWith: 'mockbeds:' } } })).toBe(2);
    await api()
      .post('/api/admin/integrations/supplier/sync')
      .set(auth(a))
      .send({ managerId: m.id, apiKey: 'wrong' })
      .expect(502);
  });
});
