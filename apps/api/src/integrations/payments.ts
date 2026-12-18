/**
 * SIMULATED payment provider ("sandbox"). No real money moves and no card data is ever accepted:
 * the client sends a test token (tok_success, tok_declined, tok_insufficient_funds, tok_timeout).
 * It behaves like a real PSP on the parts that matter for correctness: idempotent charge creation,
 * server-side charge lookup for verification, partial refunds, and HMAC-signed async webhooks.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { config } from '../config.js';
import { prisma } from '../db.js';
import { enqueue } from '../queues.js';

export type Charge = {
  id: string;
  status: 'succeeded' | 'failed';
  amount: string;
  currency: string;
  failureCode: string | null;
  refundedAmount: string;
  metadata: Record<string, string>;
};

export class ProviderTimeout extends Error {}

const OUTCOMES: Record<string, { status: Charge['status']; failureCode: string | null }> = {
  tok_success: { status: 'succeeded', failureCode: null },
  tok_timeout: { status: 'succeeded', failureCode: null }, // charge succeeds but the response is "lost"
  tok_declined: { status: 'failed', failureCode: 'card_declined' },
  tok_insufficient_funds: { status: 'failed', failureCode: 'insufficient_funds' },
};
export const TEST_TOKENS = Object.keys(OUTCOMES);

/** Test hook: make the next N refund calls fail like a provider outage. */
export const sandboxControls = { failNextRefunds: 0 };

const toCharge = (c: {
  id: string;
  status: string;
  amount: Prisma.Decimal;
  currency: string;
  failureCode: string | null;
  refundedAmount: Prisma.Decimal;
  metadata: Prisma.JsonValue;
}): Charge => ({
  id: c.id,
  status: c.status as Charge['status'],
  amount: c.amount.toFixed(2),
  currency: c.currency,
  failureCode: c.failureCode,
  refundedAmount: c.refundedAmount.toFixed(2),
  metadata: c.metadata as Record<string, string>,
});

export function signWebhook(body: string, ts = Math.floor(Date.now() / 1000)) {
  const sig = createHmac('sha256', config.PAYMENT_WEBHOOK_SECRET).update(`${ts}.${body}`).digest('hex');
  return `t=${ts},v1=${sig}`;
}

export function verifyWebhookSignature(body: string, header: string | undefined, toleranceSec = 300) {
  const parts = Object.fromEntries((header ?? '').split(',').map((p) => p.split('=') as [string, string]));
  const ts = Number(parts.t);
  if (!parts.v1 || !Number.isFinite(ts) || Math.abs(Date.now() / 1000 - ts) > toleranceSec) return false;
  const expected = Buffer.from(signWebhook(body, ts).split('v1=')[1]!, 'hex');
  const got = Buffer.from(parts.v1, 'hex');
  return got.length === expected.length && timingSafeEqual(got, expected);
}

async function emitWebhook(type: string, charge: Charge) {
  const body = JSON.stringify({
    id: `evt_${randomBytes(12).toString('hex')}`,
    type,
    created: Date.now(),
    data: charge,
  });
  // Signed by the worker at each delivery attempt (like real PSPs), so retries stay inside the replay window.
  await enqueue('webhooks', 'deliver', { url: `${config.PUBLIC_API_URL}/api/webhooks/payments`, body });
}

export const paymentProvider = {
  name: 'sandbox',

  async createCharge(input: {
    amount: string;
    currency: string;
    token: string;
    idempotencyKey: string;
    metadata: Record<string, string>;
  }): Promise<Charge> {
    const outcome = OUTCOMES[input.token];
    if (!outcome) throw new Error(`unknown sandbox token ${input.token}`);
    const existing = await prisma.sandboxCharge.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
    });
    const row =
      existing ??
      (await prisma.sandboxCharge.create({
        data: {
          id: `ch_${randomBytes(12).toString('hex')}`,
          idempotencyKey: input.idempotencyKey,
          amount: new Prisma.Decimal(input.amount),
          currency: input.currency,
          status: outcome.status,
          failureCode: outcome.failureCode,
          metadata: input.metadata,
        },
      }));
    const charge = toCharge(row);
    if (!existing)
      await emitWebhook(charge.status === 'succeeded' ? 'charge.succeeded' : 'charge.failed', charge);
    if (input.token === 'tok_timeout') throw new ProviderTimeout('sandbox provider timed out');
    return charge;
  },

  async getCharge(id: string): Promise<Charge | null> {
    const row = await prisma.sandboxCharge.findUnique({ where: { id } });
    return row ? toCharge(row) : null;
  },

  async findChargeByIdempotencyKey(key: string): Promise<Charge | null> {
    const row = await prisma.sandboxCharge.findUnique({ where: { idempotencyKey: key } });
    return row ? toCharge(row) : null;
  },

  /** Idempotent per refund key: replaying the same key never refunds twice. */
  async refund(chargeId: string, amount: string, idempotencyKey: string): Promise<{ id: string }> {
    if (sandboxControls.failNextRefunds > 0) {
      sandboxControls.failNextRefunds--;
      throw new Error('sandbox provider unavailable (simulated outage)');
    }
    return prisma.$transaction(async (tx) => {
      const [c] = await tx.$queryRaw<
        { refunded_amount: Prisma.Decimal; amount: Prisma.Decimal; metadata: any }[]
      >`
        SELECT amount, refunded_amount, metadata FROM sandbox_charges WHERE id = ${chargeId} FOR UPDATE`;
      if (!c) throw new Error('charge not found');
      const done: string[] = c.metadata?.refundKeys ?? [];
      const refundId = `re_${createHmac('sha256', 'sandbox').update(idempotencyKey).digest('hex').slice(0, 20)}`;
      if (done.includes(idempotencyKey)) return { id: refundId };
      const next = new Prisma.Decimal(c.refunded_amount).plus(amount);
      if (next.gt(c.amount)) throw new Error('refund exceeds captured amount');
      await tx.sandboxCharge.update({
        where: { id: chargeId },
        data: { refundedAmount: next, metadata: { ...c.metadata, refundKeys: [...done, idempotencyKey] } },
      });
      return { id: refundId };
    });
  },
};
