-- At most one in-flight payment per reservation. Together with payments_one_captured_per_reservation this makes a
-- double charge impossible even if application code skips its row lock.
-- If this fails on existing data, two charges are in flight for one reservation: settle them (reconciler) first.
CREATE UNIQUE INDEX "payments_one_pending_per_reservation"
  ON "payments" ("reservation_id") WHERE "status" = 'PENDING';
