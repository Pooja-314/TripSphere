import type { Tx } from '../../db.js';
import { sendEmail } from '../../integrations/email.js';
import { logger } from '../../lib/logger.js';
import { enqueue } from '../../queues.js';

export type Email = { to: string; subject: string; text: string };

export async function notify(
  tx: Tx,
  emails: Email[],
  userId: string,
  email: string,
  type: string,
  title: string,
  body: string,
) {
  await tx.notification.create({ data: { userId, type, title, body } });
  emails.push({ to: email, subject: title, text: body });
}

export async function flushEmails(emails: Email[]) {
  // Without Redis (degraded/zero-cost mode) send inline; delivery failure never affects the booking.
  for (const e of emails)
    if (!(await enqueue('email', 'send', e)))
      await sendEmail(e.to, e.subject, e.text).catch((err) => logger.warn({ err }, 'inline email failed'));
}
