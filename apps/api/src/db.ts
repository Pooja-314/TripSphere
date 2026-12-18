import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from '@prisma/client';
import { config } from './config.js';

export const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: config.DATABASE_URL }) });
export type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

// API money contract: decimals serialise as strings with at least 2 dp ("7980.00", never 7980 or "7980").
Prisma.Decimal.prototype.toJSON = function (this: Prisma.Decimal) {
  return this.toFixed(Math.max(2, this.decimalPlaces()));
};
