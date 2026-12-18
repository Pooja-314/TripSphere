/** Email adapter. REAL SMTP when SMTP_URL is set (docker-compose points it at Mailpit, a local
 *  catcher); otherwise SIMULATED with nodemailer's JSON transport (message is only logged). */
import nodemailer from 'nodemailer';
import { config } from '../config.js';
import { logger } from '../lib/logger.js';

const transport = config.SMTP_URL
  ? nodemailer.createTransport({ url: config.SMTP_URL, connectionTimeout: 5000, socketTimeout: 5000 })
  : nodemailer.createTransport({ jsonTransport: true });

export const emailMode = config.SMTP_URL ? 'smtp' : 'simulated';

export async function sendEmail(to: string, subject: string, text: string) {
  const info = await transport.sendMail({ from: config.MAIL_FROM, to, subject, text });
  logger.info(
    { to: to.replace(/(.).*@/, '$1***@'), subject, mode: emailMode, messageId: info.messageId },
    'email sent',
  );
  return info.messageId;
}
