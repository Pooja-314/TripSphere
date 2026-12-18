import jwt from 'jsonwebtoken';
import { describe, expect, it } from 'vitest';
import { prisma } from '../src/db.js';
import { api, auth, hotel, PASSWORD, user } from './helpers.js';

const cookieOf = (res: { headers: Record<string, any> }) =>
  (res.headers['set-cookie'] as string[]).find((c) => c.startsWith('ts_refresh='))!.split(';')[0]!;

describe('registration and login', () => {
  it('registers a traveler (role cannot be self-assigned) and hashes the password', async () => {
    const email = `new-${Date.now()}@example.test`;
    const res = await api()
      .post('/api/auth/register')
      .send({ email, password: 'Str0ngPassword', fullName: 'New User', role: 'ADMIN' })
      .expect(201);
    expect(res.body.user.role).toBe('TRAVELER');
    expect(res.body.accessToken).toBeTruthy();
    expect(res.headers['set-cookie'][0]).toMatch(/HttpOnly/i);
    const row = await prisma.user.findUniqueOrThrow({ where: { email } });
    expect(row.passwordHash).toMatch(/^\$2[aby]\$/);
    expect(JSON.stringify(res.body)).not.toContain('passwordHash');
  });

  it('rejects weak passwords, bad emails and duplicates', async () => {
    await api()
      .post('/api/auth/register')
      .send({ email: 'x@example.test', password: 'short', fullName: 'X Y' })
      .expect(400);
    await api()
      .post('/api/auth/register')
      .send({ email: 'not-an-email', password: 'Str0ngPassword', fullName: 'X Y' })
      .expect(400);
    const u = await user();
    await api()
      .post('/api/auth/register')
      .send({ email: u.email, password: 'Str0ngPassword', fullName: 'X Y' })
      .expect(409);
  });

  it('gives the same error for unknown email and wrong password', async () => {
    const u = await user();
    const a = await api()
      .post('/api/auth/login')
      .send({ email: u.email, password: 'WrongPass123' })
      .expect(401);
    const b = await api()
      .post('/api/auth/login')
      .send({ email: 'nobody@example.test', password: 'WrongPass123' })
      .expect(401);
    expect(a.body.error.message).toBe(b.body.error.message);
  });

  it('rejects missing, malformed, tampered and expired tokens', async () => {
    await api().get('/api/auth/me').expect(401);
    await api().get('/api/auth/me').set('Authorization', 'Bearer nope').expect(401);
    const u = await user();
    const forged = jwt.sign({ role: 'ADMIN' }, 'wrong-secret-wrong-secret-wrong-secret-xx', {
      subject: u.id,
    });
    await api().get('/api/auth/me').set('Authorization', `Bearer ${forged}`).expect(401);
    const expired = jwt.sign({ role: 'TRAVELER' }, process.env.JWT_ACCESS_SECRET!, {
      subject: u.id,
      expiresIn: -10,
    });
    await api().get('/api/auth/me').set('Authorization', `Bearer ${expired}`).expect(401);
    const none = jwt.sign({ role: 'ADMIN', sub: u.id }, '', { algorithm: 'none' as any });
    await api().get('/api/auth/me').set('Authorization', `Bearer ${none}`).expect(401);
  });

  it('blocks deactivated users immediately, even with a valid token', async () => {
    const u = await user();
    await api().get('/api/auth/me').set(auth(u)).expect(200);
    await prisma.user.update({ where: { id: u.id }, data: { isActive: false } });
    await api().get('/api/auth/me').set(auth(u)).expect(401);
    await api().post('/api/auth/login').send({ email: u.email, password: PASSWORD }).expect(401);
  });

  it('updates the profile but not the role', async () => {
    const u = await user();
    await api().patch('/api/auth/me').set(auth(u)).send({ role: 'ADMIN' }).expect(400);
    const r = await api().patch('/api/auth/me').set(auth(u)).send({ fullName: 'Renamed Person' }).expect(200);
    expect(r.body.fullName).toBe('Renamed Person');
  });
});

describe('refresh token rotation', () => {
  it('rotates on every refresh and detects reuse by revoking the whole family', async () => {
    const u = await user();
    const c1 = cookieOf({ headers: { 'set-cookie': u.cookie } });
    const r1 = await api().post('/api/auth/refresh').set('Cookie', c1).expect(200);
    const c2 = cookieOf(r1);
    expect(c2).not.toBe(c1);
    // Attacker replays the old token -> family revoked, including the legitimate c2.
    await api().post('/api/auth/refresh').set('Cookie', c1).expect(401);
    const r3 = await api().post('/api/auth/refresh').set('Cookie', c2).expect(401);
    expect(['REFRESH_TOKEN_REUSED', 'INVALID_REFRESH_TOKEN']).toContain(r3.body.error.code);
    expect(
      await prisma.auditLog.count({ where: { action: 'auth.refresh_reuse_detected', entityId: u.id } }),
    ).toBeGreaterThanOrEqual(1);
  });

  it('concurrent refreshes with one token: exactly one wins', async () => {
    const u = await user();
    const c1 = cookieOf({ headers: { 'set-cookie': u.cookie } });
    const rs = await Promise.all(
      Array.from({ length: 4 }, () => api().post('/api/auth/refresh').set('Cookie', c1)),
    );
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
  });

  it('logout and password change revoke refresh tokens', async () => {
    const u = await user();
    const c1 = cookieOf({ headers: { 'set-cookie': u.cookie } });
    await api().post('/api/auth/logout').set('Cookie', c1).expect(204);
    await api().post('/api/auth/refresh').set('Cookie', c1).expect(401);

    const v = await user();
    const cv = cookieOf({ headers: { 'set-cookie': v.cookie } });
    await api()
      .post('/api/auth/change-password')
      .set(auth(v))
      .send({ currentPassword: 'wrong', newPassword: 'N3wPassword!!' })
      .expect(400);
    await api()
      .post('/api/auth/change-password')
      .set(auth(v))
      .send({ currentPassword: PASSWORD, newPassword: 'N3wPassword!!' })
      .expect(200);
    await api().post('/api/auth/refresh').set('Cookie', cv).expect(401);
    await api().post('/api/auth/login').send({ email: v.email, password: 'N3wPassword!!' }).expect(200);
  });
});

describe('RBAC and resource-level authorization', () => {
  it('enforces roles on every area', async () => {
    const [t, m, s, a] = await Promise.all([
      user(),
      user('PROPERTY_MANAGER'),
      user('SUPPORT_AGENT'),
      user('ADMIN'),
    ]);
    await api().get('/api/manager/properties').set(auth(t)).expect(403);
    await api().get('/api/support/refunds').set(auth(t)).expect(403);
    await api().get('/api/admin/users').set(auth(m)).expect(403);
    await api().get('/api/admin/users').set(auth(s)).expect(403);
    await api().get('/api/support/refunds').set(auth(m)).expect(403);
    await api().get('/api/manager/properties').set(auth(m)).expect(200);
    await api().get('/api/support/refunds').set(auth(s)).expect(200);
    await api().get('/api/admin/users').set(auth(a)).expect(200);
    await api().get('/api/support/refunds').set(auth(a)).expect(200);
  });

  it("managers cannot touch another manager's property", async () => {
    const [m1, m2] = await Promise.all([user('PROPERTY_MANAGER'), user('PROPERTY_MANAGER')]);
    const h = await hotel({ managerId: m1.id });
    await api()
      .patch(`/api/manager/properties/${h.property.id}`)
      .set(auth(m2))
      .send({ name: 'Hijacked name' })
      .expect(403);
    await api()
      .put(`/api/manager/room-types/${h.roomType.id}/inventory`)
      .set(auth(m2))
      .send({ from: '2030-01-01', to: '2030-01-02', totalUnits: 0 })
      .expect(403);
    await api().get(`/api/manager/properties/${h.property.id}/reservations`).set(auth(m2)).expect(403);
    await api()
      .patch(`/api/manager/rate-plans/${h.ratePlan.id}`)
      .set(auth(m2))
      .send({ baseRate: '1.00' })
      .expect(403);
    await api()
      .patch(`/api/manager/properties/${h.property.id}`)
      .set(auth(m1))
      .send({ name: 'Renamed by owner' })
      .expect(200);
  });
});
