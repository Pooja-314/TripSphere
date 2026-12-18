import { randomUUID } from 'node:crypto';
import { Prisma, type Role } from '@prisma/client';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/db.js';
import { hashPassword } from '../src/modules/auth.js';
import { signWebhook } from '../src/integrations/payments.js';

export const app = createApp();
export const api = () => request(app);
export const PASSWORD = 'Testing#12345';
export const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
export const idem = () => `test-${randomUUID()}`;

export async function user(role: Role = 'TRAVELER') {
  const email = `${role.toLowerCase()}-${randomUUID().slice(0, 8)}@example.test`;
  const u = await prisma.user.create({
    data: { email, fullName: `Test ${role}`, role, passwordHash: await hashPassword(PASSWORD) },
  });
  const res = await api().post('/api/auth/login').send({ email, password: PASSWORD }).expect(200);
  return {
    ...u,
    token: res.body.accessToken as string,
    cookie: res.headers['set-cookie'] as unknown as string[],
  };
}
export const auth = (u: { token: string }) => ({ Authorization: `Bearer ${u.token}` });

/** Property with one room type of `rooms` units, inventory for 60 days, and the given plan. */
export async function hotel(
  opts: {
    rooms?: number;
    policy?: 'FLEXIBLE' | 'MODERATE' | 'NON_REFUNDABLE';
    rate?: string;
    tz?: string;
    managerId?: string;
  } = {},
) {
  const managerId = opts.managerId ?? (await user('PROPERTY_MANAGER')).id;
  const tag = randomUUID().slice(0, 8);
  const p = await prisma.property.create({
    data: {
      managerId,
      name: `Hotel ${tag}`,
      slug: `hotel-${tag}`,
      description: 'Test hotel',
      city: `City-${tag}`,
      country: 'India',
      address: '1 Test Rd',
      starRating: 4,
      timezone: opts.tz ?? 'Asia/Kolkata',
      amenities: ['wifi'],
      images: [],
    },
  });
  const rooms = opts.rooms ?? 5;
  const rt = await prisma.roomType.create({
    data: { propertyId: p.id, name: 'Deluxe', totalRooms: rooms, maxOccupancy: 3, amenities: [] },
  });
  const rp = await prisma.ratePlan.create({
    data: {
      roomTypeId: rt.id,
      code: 'STD',
      name: 'Standard',
      baseRate: new Prisma.Decimal(opts.rate ?? '4000.00'),
      cancellationPolicy: opts.policy ?? 'FLEXIBLE',
    },
  });
  await prisma.roomInventory.createMany({
    data: Array.from({ length: 60 }, (_, i) => ({
      roomTypeId: rt.id,
      date: new Date(day(i)),
      totalUnits: rooms,
    })),
  });
  return { property: p, roomType: rt, ratePlan: rp, managerId };
}

export const inventory = (roomTypeId: string) =>
  prisma.roomInventory.findMany({ where: { roomTypeId }, orderBy: { date: 'asc' } });

export async function hold(
  u: { token: string },
  ratePlanId: string,
  checkIn = day(5),
  checkOut = day(7),
  units = 1,
) {
  return api()
    .post('/api/holds')
    .set(auth(u))
    .set('Idempotency-Key', idem())
    .send({ ratePlanId, checkIn, checkOut, adults: units, units });
}

export async function booking(
  u: { token: string; email: string; fullName: string },
  ratePlanId: string,
  checkIn = day(5),
  checkOut = day(7),
  units = 1,
) {
  const h = await hold(u, ratePlanId, checkIn, checkOut, units);
  if (h.status !== 201) throw new Error(`hold failed ${h.status} ${JSON.stringify(h.body)}`);
  const b = await api()
    .post('/api/bookings')
    .set(auth(u))
    .set('Idempotency-Key', idem())
    .send({ holdId: h.body.id, guestName: u.fullName, guestEmail: u.email })
    .expect(201);
  return b.body as { id: string; holdId: string; totalAmount: string; reference: string };
}

export const pay = (u: { token: string }, id: string, paymentToken = 'tok_success', key = idem()) =>
  api().post(`/api/bookings/${id}/pay`).set(auth(u)).set('Idempotency-Key', key).send({ paymentToken });

export function webhook(event: object, signature?: string) {
  const body = JSON.stringify(event);
  return api()
    .post('/api/webhooks/payments')
    .set('content-type', 'application/json')
    .set('x-sandbox-signature', signature ?? signWebhook(body))
    .send(body);
}
