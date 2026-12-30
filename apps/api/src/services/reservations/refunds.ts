import { prisma } from '../../db.js';
import { paymentProvider } from '../../integrations/payments.js';
import { audit } from '../../lib/audit.js';
import { enqueue } from '../../queues.js';
import { flushEmails, notify, type Email } from './notifications.js';

const MAX_REFUND_ATTEMPTS = 5;

/** Attempt a refund once. Safe to call concurrently and repeatedly (provider call is idempotent per refund id). */
export async function processRefund(refundId: string) {
  const claimed = await prisma.$transaction(async (tx) => {
    const [row] = await tx.$queryRaw<
      { status: string }[]
    >`SELECT status FROM refunds WHERE id = ${refundId}::uuid FOR UPDATE SKIP LOCKED`;
    if (row?.status !== 'PENDING') return null;
    return tx.refund.update({
      where: { id: refundId },
      data: { attempts: { increment: 1 } },
      include: { payment: true, reservation: true },
    });
  });
  if (!claimed) return null;
  try {
    const res = await paymentProvider.refund(
      claimed.payment.providerRef!,
      claimed.amount.toFixed(2),
      claimed.id,
    );
    const emails: Email[] = [];
    await prisma.$transaction(async (tx) => {
      await tx.refund.update({
        where: { id: refundId },
        data: { status: 'SUCCEEDED', providerRef: res.id, lastError: null },
      });
      const full = claimed.amount.equals(claimed.payment.amount);
      await tx.payment.update({
        where: { id: claimed.paymentId },
        data: { status: full ? 'REFUNDED' : 'PARTIALLY_REFUNDED' },
      });
      await notify(
        tx,
        emails,
        claimed.reservation.userId,
        claimed.reservation.guestEmail,
        'REFUND_SUCCEEDED',
        `Refund issued for ${claimed.reservation.reference}`,
        `${claimed.reservation.currency} ${claimed.amount.toFixed(2)} is on its way to your original payment method.`,
      );
      await audit(tx, null, 'refund.succeeded', 'Refund', refundId, { amount: claimed.amount.toFixed(2) });
    });
    await flushEmails(emails);
  } catch (err) {
    const msg = (err as Error).message;
    const dead = claimed.attempts >= MAX_REFUND_ATTEMPTS;
    await prisma.refund.update({
      where: { id: refundId },
      data: { lastError: msg, ...(dead ? { status: 'FAILED' } : {}) },
    });
    await audit(prisma, null, dead ? 'refund.failed' : 'refund.retry_scheduled', 'Refund', refundId, {
      attempt: claimed.attempts,
      error: msg,
    });
    if (dead) {
      await prisma.failedJob.create({
        data: {
          queue: 'refunds',
          jobName: 'process-refund',
          payload: { refundId },
          error: msg,
          attempts: claimed.attempts,
        },
      });
    } else {
      await enqueue(
        'refunds',
        'process-refund',
        { refundId },
        { delay: 2000 * 2 ** claimed.attempts, attempts: 1 },
      );
    }
  }
  return prisma.refund.findUnique({ where: { id: refundId } });
}

export async function retryPendingRefunds() {
  const pending = await prisma.refund.findMany({
    where: { status: 'PENDING', updatedAt: { lt: new Date(Date.now() - 30_000) } },
    take: 50,
  });
  for (const r of pending) await processRefund(r.id);
  return pending.length;
}
