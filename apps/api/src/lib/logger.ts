import pino from 'pino';
import { config } from '../config.js';

// Sensitive fields never reach logs.
export const logger = pino({
  level: config.isTest ? 'silent' : (process.env.LOG_LEVEL ?? 'info'),
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'req.headers["x-internal-key"]',
      'res.headers["set-cookie"]',
      '*.password',
      '*.passwordHash',
      '*.token',
      '*.refreshToken',
      '*.paymentToken',
      '*.guestPhone',
    ],
    censor: '[REDACTED]',
  },
});
