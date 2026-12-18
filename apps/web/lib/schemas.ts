import { z } from 'zod';

// Mirrors server rules so users get instant feedback; the server re-validates everything.
export const passwordSchema = z
  .string()
  .min(10, 'At least 10 characters')
  .regex(/[a-z]/, 'Add a lowercase letter')
  .regex(/[A-Z]/, 'Add an uppercase letter')
  .regex(/\d/, 'Add a digit');

export const loginSchema = z.object({
  email: z.string().email('Enter a valid email'),
  password: z.string().min(1, 'Required'),
});
export const registerSchema = z.object({
  fullName: z.string().trim().min(2, 'Enter your name'),
  email: z.string().email('Enter a valid email'),
  password: passwordSchema,
});

export const searchSchema = z
  .object({
    destination: z.string().trim().max(80),
    checkIn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick a date'),
    checkOut: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick a date'),
    adults: z.coerce.number().int().min(1).max(16),
    children: z.coerce.number().int().min(0).max(10),
    rooms: z.coerce.number().int().min(1).max(8),
  })
  .refine((v) => v.checkOut > v.checkIn, { message: 'Check-out must be after check-in', path: ['checkOut'] })
  .refine((v) => v.adults >= v.rooms, { message: 'Each room needs an adult', path: ['adults'] });

export const guestSchema = z.object({
  guestName: z.string().trim().min(2, 'Enter the lead guest name'),
  guestEmail: z.string().email('Enter a valid email'),
  guestPhone: z
    .union([z.literal(''), z.string().regex(/^[+\d][\d\s-]{6,19}$/, 'Enter a valid phone')])
    .optional(),
  specialRequests: z.string().max(500).optional(),
});

export const searchResultSchema = z.object({
  total: z.number(),
  results: z.array(
    z.object({
      id: z.string(),
      slug: z.string(),
      name: z.string(),
      city: z.string(),
      country: z.string(),
      star_rating: z.number(),
      guest_rating: z.string(),
      review_count: z.number(),
      amenities: z.array(z.string()),
      nightly_from: z.string(),
      total_from: z.string(),
      cheapest_room: z.string(),
      cheapest_plan: z.string(),
      score: z.string(),
    }),
  ),
});
export type SearchResult = z.infer<typeof searchResultSchema>['results'][number];

/** First message per field: users fix one rule at a time. */
export const fieldErrors = (e: z.ZodError) =>
  Object.fromEntries(e.issues.toReversed().map((i) => [i.path.join('.'), i.message]));
