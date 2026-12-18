/** Incident simulations (see docs/INCIDENT_POSTMORTEMS.md). Each reproduces a failure mode and asserts the
 *  system degrades safely. */
import { afterEach, describe, expect, it } from 'vitest';
import { config } from '../src/config.js';
import { prisma } from '../src/db.js';
import { paymentProvider, sandboxControls, signWebhook } from '../src/integrations/payments.js';
import { enqueue } from '../src/queues.js';
import { reconcilePendingPayments, retryPendingRefunds } from '../src/services/reservations.js';
import { api, auth, booking, day, hold, hotel, inventory, pay, user, webhook } from './helpers.js';

afterEach(() => {
  sandboxControls.failNextRefunds = 0;
  (config as any).PRICING_URL = process.env.PRICING_URL;
});

describe('INC-1 pricing service outage', () => {
  it('fails closed with 503 and leaves inventory untouched', async () => {
    const h = await hotel({ rooms: 2 });
    const t = await user();
    (config as any).PRICING_URL = 'http://127.0.0.1:9'; // nothing listens here
    const r = await hold(t, h.ratePlan.id);
    expect(r.status).toBe(503);
    expect(r.body.error.code).toBe('UPSTREAM_UNAVAILABLE');
    expect((await inventory(h.roomType.id)).every((x) => x.heldUnits === 0)).toBe(true);
    const ready = await api().get('/ready');
    expect(ready.status).toBe(503);
    expect(ready.body.checks.pricing).toBe('down');
  });
});

describe('INC-2 payment provider timeout (charge succeeded, response lost)', () => {
  it('keeps the payment PENDING (never guesses) and the webhook confirms it later', async () => {
    const h = await hotel();
    const t = await user();
    const b = await booking(t, h.ratePlan.id);
    const r = await pay(t, b.id, 'tok_timeout').expect(202);
    expect(r.body.payment.status).toBe('PENDING');
    expect((await prisma.reservation.findUniqueOrThrow({ where: { id: b.id } })).status).toBe(
      'PENDING_PAYMENT',
    );
    await pay(t, b.id).expect(409); // no second charge while one is in flight
    const charge = (await paymentProvider.findChargeByIdempotencyKey(r.body.payment.id))!;
    await webhook({ id: `evt_${charge.id}`, type: 'charge.succeeded', data: charge }).expect(200);
    expect((await prisma.reservation.findUniqueOrThrow({ where: { id: b.id } })).status).toBe('CONFIRMED');
  });

  it('the reconciler settles stuck payments when the webhook is also lost', async () => {
    const h = await hotel();
    const t = await user();
    const b = await booking(t, h.ratePlan.id);
    const r = await pay(t, b.id, 'tok_timeout').expect(202);
    await prisma.payment.update({
      where: { id: r.body.payment.id },
      data: { createdAt: new Date(Date.now() - 10 * 60_000) },
    });
    expect(await reconcilePendingPayments()).toBeGreaterThanOrEqual(1);
    expect((await prisma.reservation.findUniqueOrThrow({ where: { id: b.id } })).status).toBe('CONFIRMED');
  });
});

describe('INC-3 refund provider outage', () => {
  it('retries with a bounded budget, dead-letters, then support retry succeeds', async () => {
    const h = await hotel();
    const [t, s] = await Promise.all([user(), user('SUPPORT_AGENT')]);
    const b = await booking(t, h.ratePlan.id, day(12), day(13));
    await pay(t, b.id).expect(200);
    sandboxControls.failNextRefunds = 100;
    await api().post(`/api/bookings/${b.id}/cancel`).set(auth(t)).send({ reason: 'outage test' }).expect(200);
    let refund = await prisma.refund.findFirstOrThrow({ where: { reservationId: b.id } });
    expect(refund.status).toBe('PENDING');
    for (let i = 0; i < 6; i++) {
      await prisma.refund.update({
        where: { id: refund.id },
        data: { updatedAt: new Date(Date.now() - 60_000) },
      });
      await retryPendingRefunds();
    }
    refund = await prisma.refund.findUniqueOrThrow({ where: { id: refund.id } });
    expect(refund.status).toBe('FAILED');
    expect(refund.attempts).toBe(5);
    expect(
      await prisma.failedJob.count({ where: { queue: 'refunds', resolvedAt: null } }),
    ).toBeGreaterThanOrEqual(1);
    sandboxControls.failNextRefunds = 0;
    const retried = await api().post(`/api/support/refunds/${refund.id}/retry`).set(auth(s)).expect(200);
    expect(retried.body.status).toBe('SUCCEEDED');
    const charge = await paymentProvider.getCharge(
      (await prisma.payment.findFirstOrThrow({ where: { reservationId: b.id } })).providerRef!,
    );
    expect(charge?.refundedAmount).toBe(b.totalAmount); // refunded exactly once despite 6 attempts
  });
});

describe('INC-4 forged / replayed webhooks', () => {
  it('rejects bad signatures, tampered bodies and stale timestamps', async () => {
    const event = {
      id: 'evt_forged',
      type: 'charge.succeeded',
      data: { id: 'ch_x', metadata: { paymentId: 'x' } },
    };
    await webhook(event, 't=1,v1=deadbeef').expect(401);
    const body = JSON.stringify(event);
    const sig = signWebhook(body);
    await api()
      .post('/api/webhooks/payments')
      .set('content-type', 'application/json')
      .set('x-sandbox-signature', sig)
      .send(body.replace('ch_x', 'ch_y'))
      .expect(401);
    const stale = signWebhook(body, Math.floor(Date.now() / 1000) - 3600);
    await webhook(event, stale).expect(401);
  });

  it('a webhook claiming success for a declined charge cannot confirm the booking', async () => {
    const h = await hotel();
    const t = await user();
    const b = await booking(t, h.ratePlan.id);
    const r = await pay(t, b.id, 'tok_declined').expect(200);
    const p = await prisma.payment.findUniqueOrThrow({ where: { id: r.body.payment.id } });
    // Correctly signed but lying payload: we re-read the charge from the provider and ignore the claim.
    await webhook({
      id: 'evt_liar',
      type: 'charge.succeeded',
      data: { id: p.providerRef, status: 'succeeded', metadata: { paymentId: p.id } },
    }).expect(200);
    expect((await prisma.reservation.findUniqueOrThrow({ where: { id: b.id } })).status).toBe(
      'PENDING_PAYMENT',
    );
  });
});

describe('INC-5 Redis unavailable', () => {
  it('queue failures never break bookings (DB stays source of truth)', async () => {
    expect(await enqueue('email', 'send', { to: 'x@example.test' })).toBe(false); // REDIS_URL empty in tests
    const h = await hotel();
    const t = await user();
    const b = await booking(t, h.ratePlan.id);
    await pay(t, b.id).expect(200);
  });
});

describe('observability', () => {
  it('propagates request ids, sets secure headers and redacts nothing sensitive into responses', async () => {
    const r = await api().get('/health').set('x-request-id', 'trace-12345678');
    expect(r.headers['x-request-id']).toBe('trace-12345678');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['x-powered-by']).toBeUndefined();
    const e = await api().get('/api/bookings/not-a-uuid').set('Authorization', 'Bearer x');
    expect(e.body.error.requestId).toBeTruthy();
    const cors = await api().get('/health').set('Origin', 'https://evil.example');
    expect(cors.headers['access-control-allow-origin']).toBeUndefined();
    const m = await api().get('/metrics').expect(200);
    expect(m.text).toContain('http_request_duration_seconds');
  });
});
