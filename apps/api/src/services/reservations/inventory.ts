import type { Tx } from '../../db.js';
import { fromDbDate, nightsBetween } from '../../lib/dates.js';
import { conflict } from '../../lib/errors.js';

/** Lock the stay's inventory rows in date order and verify every night exists. */
export async function lockNights(tx: Tx, roomTypeId: string, checkIn: Date, checkOut: Date) {
  const ci = fromDbDate(checkIn);
  const co = fromDbDate(checkOut);
  const rows = await tx.$queryRaw<
    { date: Date; total_units: number; held_units: number; booked_units: number }[]
  >`
    SELECT date, total_units, held_units, booked_units FROM room_inventory
    WHERE room_type_id = ${roomTypeId}::uuid AND date >= ${ci}::date AND date < ${co}::date
    ORDER BY date FOR UPDATE`;
  if (rows.length !== nightsBetween(ci, co))
    throw conflict('NOT_AVAILABLE', 'Room is not sellable for every night of this stay');
  return rows;
}

/** Atomically shift units between free/held/booked for every night of a stay. */
export async function adjustNights(
  tx: Tx,
  roomTypeId: string,
  checkIn: Date,
  checkOut: Date,
  dHeld: number,
  dBooked: number,
) {
  const ci = fromDbDate(checkIn);
  const co = fromDbDate(checkOut);
  const n = await tx.$executeRaw`
    UPDATE room_inventory SET held_units = held_units + ${dHeld}, booked_units = booked_units + ${dBooked}, updated_at = now()
    WHERE room_type_id = ${roomTypeId}::uuid AND date >= ${ci}::date AND date < ${co}::date
      AND held_units + ${dHeld} >= 0 AND booked_units + ${dBooked} >= 0
      AND held_units + booked_units + ${dHeld} + ${dBooked} <= total_units`;
  if (n !== nightsBetween(ci, co)) throw conflict('SOLD_OUT', 'Not enough rooms left for these dates');
}
