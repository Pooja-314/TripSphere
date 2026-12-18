import 'dotenv/config';
import { defineConfig } from 'prisma/config';
import { PrismaPg } from '@prisma/adapter-pg';

// Default: native schema engine (CI, Docker). PRISMA_WASM=1 switches to the WASM engine +
// pg adapter for `migrate diff` in networks that block binaries.prisma.sh.
const wasm = process.env.PRISMA_WASM === '1';
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { seed: 'tsx prisma/seed.ts' },
  ...(wasm
    ? {
        experimental: { adapter: true },
        engine: 'js' as const,
        adapter: async () => new PrismaPg({ connectionString: process.env.DATABASE_URL! }),
      }
    : {}),
});
