import 'dotenv/config';
import { z } from 'zod';

const env = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().default(4000),
    DATABASE_URL: z.string().url(),
    REDIS_URL: z.string().default(''), // empty = queues disabled (unit/integration tests)
    JWT_ACCESS_SECRET: z.string().min(32),
    ACCESS_TOKEN_TTL: z.string().default('15m'),
    REFRESH_TOKEN_DAYS: z.coerce.number().default(7),
    BCRYPT_ROUNDS: z.coerce.number().min(4).max(15).default(12),
    CORS_ORIGINS: z.string().default('http://localhost:3000'),
    PRICING_URL: z.string().url().default('http://localhost:8000'),
    INTERNAL_API_KEY: z.string().min(16),
    PAYMENT_WEBHOOK_SECRET: z.string().min(16),
    PUBLIC_API_URL: z.string().url().default('http://localhost:4000'),
    HOLD_TTL_SECONDS: z.coerce.number().default(600),
    MAX_ACTIVE_HOLDS_PER_USER: z.coerce.number().default(5),
    MAX_PAYMENT_ATTEMPTS: z.coerce.number().default(3),
    SMTP_URL: z.string().default(''), // empty = emails logged as JSON (simulated)
    MAIL_FROM: z.string().default('TripSphere <no-reply@tripsphere.local>'),
    GEOCODER: z.enum(['mock', 'nominatim']).default('mock'),
    NOMINATIM_USER_AGENT: z.string().default('TripSphere/1.0 (assessment project)'),
    RATE_LIMIT_PER_MIN: z.coerce.number().default(300),
    AUTH_RATE_LIMIT_PER_15MIN: z.coerce.number().default(20),
    TRUST_PROXY: z.coerce.number().default(0),
    COOKIE_INSECURE: z.enum(['true', 'false']).default('false'), // only for plain-http local demos
  })
  .parse(process.env);

export const config = { ...env, isProd: env.NODE_ENV === 'production', isTest: env.NODE_ENV === 'test' };
