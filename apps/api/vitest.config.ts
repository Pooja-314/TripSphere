import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globalSetup: ['tests/global-setup.ts'],
    fileParallelism: false, // files share one real database
    testTimeout: 30_000,
    hookTimeout: 60_000,
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgresql://trip:trip@localhost:5432/tripsphere_test',
      REDIS_URL: '',
      JWT_ACCESS_SECRET: 'test-secret-test-secret-test-secret-test-secret',
      INTERNAL_API_KEY: 'test-internal-key',
      PAYMENT_WEBHOOK_SECRET: 'test-webhook-secret',
      PRICING_URL: process.env.TEST_PRICING_URL ?? 'http://127.0.0.1:8011',
      BCRYPT_ROUNDS: '4',
      AUTH_RATE_LIMIT_PER_15MIN: '1000',
      RATE_LIMIT_PER_MIN: '100000',
    },
  },
});
