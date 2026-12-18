import { z } from 'zod';

export const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD')
  .refine((s) => !Number.isNaN(Date.parse(s)), 'Invalid date');
/** @db.Date columns are stored as UTC midnight. */
export const toDbDate = (s: string) => new Date(`${s}T00:00:00.000Z`);
export const fromDbDate = (d: Date) => d.toISOString().slice(0, 10);
export const addDays = (s: string, n: number) => fromDbDate(new Date(toDbDate(s).getTime() + n * 86_400_000));
export const nightsBetween = (a: string, b: string) =>
  Math.round((toDbDate(b).getTime() - toDbDate(a).getTime()) / 86_400_000);
