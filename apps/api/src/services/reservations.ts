/**
 * Reservation consistency engine.
 *
 * Invariant: for every room_inventory row, 0 <= held_units + booked_units <= total_units.
 * Guaranteed by (1) row locks taken in a fixed order (date ASC) inside a PostgreSQL transaction,
 * (2) re-checking free capacity under the lock, and (3) a CHECK constraint as the final backstop.
 * Redis is never used for locking.
 *
 * Lock order everywhere: payment -> reservation -> hold -> inventory rows (date ASC).
 */
export * from './reservations/holds.js';
export * from './reservations/bookings.js';
export * from './reservations/payments.js';
export * from './reservations/cancellation.js';
export * from './reservations/refunds.js';
